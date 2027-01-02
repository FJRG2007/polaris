/**
 * The online rooms of the real-time games. The server alone moves anything: a
 * screen sends what its player wants and is sent what it may see. Nothing is
 * stored; a room lives in this process while somebody is watching it.
 */

import * as games from "./game";
import * as presence from "../party/presence";
import { randomBytes, randomInt } from "node:crypto";
import type { HouseRules } from "../party/rules/options";
import { TICK_MS, type LiveInput, type LiveKind } from "./types";

/** A seat whose screen has been gone this long leaves the game. */
export const SEAT_GONE_MS = presence.CASUAL_HOLD_MS;
/** A room nobody watches is dropped after this, so one player may come back. */
export const EMPTY_MS = presence.CASUAL_HOLD_MS;
/** A room nobody touches is dropped after this, watched or not. */
const IDLE_MS = 2 * 60 * 60_000;
export const PER_OWNER = 2;
export const TOTAL_ROOMS = 40;
/** Bodies every room together may move, so the tick stays inside its budget. */
export const TOTAL_WEIGHT = 800;
const INPUTS_PER_SECOND = 40;
const STREAMS_PER_SEAT = 2;
const STREAMS_PER_ROOM = 80;
/** Steps caught up after a stall; the rest are dropped rather than rushed. */
const CATCH_UP = 3;

export interface Listener {
    readonly token: string;
    /** False while the connection is still behind: its frame is skipped. */
    readonly ready: () => boolean;
    readonly send: (frame: games.Frame) => void;
    readonly end: () => void;
}

/** A player whose screen dropped, and how long their seat is still theirs. */
export interface Away {
    readonly name: string;
    readonly leftMs: number;
}

interface Watcher extends Listener {
    frame: () => games.Frame;
}

interface Held {
    seat: games.Seat | null;
    readonly userId: string;
    seq: number;
    readonly name: string;
    /** The last moment its screen was there. */
    seenAt: number;
    /** When it last answered a ping, for the screens that do. */
    pingedAt: number | null;
    /** Whether the computer is playing it until its player returns. */
    stoodIn: boolean;
    recent: number[];
}

interface Room {
    readonly code: string;
    readonly kind: LiveKind;
    readonly ownerId: string;
    /** The place of a screen that only shows the room (a TV). */
    readonly screenToken: string;
    readonly game: games.LiveGame;
    readonly seats: Map<string, Held>;
    readonly watchers: Set<Watcher>;
    timer: ReturnType<typeof setInterval>;
    last: number;
    owed: number;
    emptySince: number | null;
    sweptAt: number;
    touchedAt: number;
    away: readonly Away[];
}

const KEY = Symbol.for("polaris.arcade.live-rooms");
const store = globalThis as unknown as Record<symbol, Map<string, Room> | undefined>;
const rooms: Map<string, Room> = (store[KEY] ??= new Map());

const newToken = () => randomBytes(16).toString("hex");

export type JoinRefusal = "missing" | "full";

function freeCode(): string {
    for (;;) {
        const code = String(randomInt(1_000_000)).padStart(6, "0");
        if (!rooms.has(code)) return code;
    }
}

export function closeRoom(code: string): void {
    const room = rooms.get(code);
    if (!room) return;
    rooms.delete(code);
    clearInterval(room.timer);
    for (const watcher of room.watchers) watcher.end();
}

function tick(room: Room): void {
    const now = Date.now();
    if (!room.watchers.size) {
        // Paused while empty: nobody is there to see it move
        room.last = now;
        room.emptySince ??= now;
        if (now - room.emptySince >= EMPTY_MS) closeRoom(room.code);
        return;
    }
    room.emptySince = null;
    // Once a second: a seat whose screen went away stops taking a place
    if (now - room.sweptAt >= 1_000) {
        room.sweptAt = now;
        const watched = new Set([...room.watchers].map((each) => each.token));
        const silent = (seat: Held) =>
            seat.pingedAt !== null && now - seat.pingedAt >= presence.SILENT_MS;
        const there = new Set(
            [...room.seats].flatMap(([token, seat]) =>
                watched.has(token) && !silent(seat) ? [token] : []
            )
        );
        const away: Away[] = [];
        for (const [token, seat] of room.seats) {
            if (there.has(token)) {
                seat.seenAt = now;
                standIn(room, seat, false);
                continue;
            }
            // Still streaming but silent: gone since its last answer
            if (watched.has(token)) seat.seenAt = seat.pingedAt!;
            const gone = now - seat.seenAt;
            if (gone >= SEAT_GONE_MS) {
                if (seat.seat) room.game.leave(seat.seat);
                room.seats.delete(token);
            } else if (gone >= presence.AWAY_GRACE_MS) {
                // Only while somebody else plays: a lone player's game is not played for them
                standIn(room, seat, there.size > 0);
                away.push({ name: seat.name, leftMs: SEAT_GONE_MS - gone });
            }
        }
        room.away = away;
    }
    if (now - room.touchedAt >= IDLE_MS) return closeRoom(room.code);
    room.owed = Math.min(room.owed + now - room.last, TICK_MS * CATCH_UP);
    room.last = now;
    let moved = false;
    // Half a step early counts, so a timer that fires a hair soon still moves
    while (room.owed >= TICK_MS / 2) {
        room.owed -= TICK_MS;
        room.game.step();
        moved = true;
    }
    if (!moved) return;
    for (const watcher of room.watchers)
        if (watcher.ready()) watcher.send(frameFor(room, watcher));
}

/** A screen's frame, with who dropped where anybody has. */
function frameFor(room: Room, watcher: Watcher): games.Frame & { away?: readonly Away[] } {
    const frame = watcher.frame();
    return room.away.length ? { ...frame, away: room.away } : frame;
}

function standIn(room: Room, seat: Held, on: boolean) {
    if (!seat.seat || seat.stoodIn === on) return;
    seat.stoodIn = on;
    room.game.standIn(seat.seat, on, seat.name);
}

const weight = () => [...rooms.values()].reduce((sum, room) => sum + room.game.weight, 0);

export function createRoom(input: {
    kind: LiveKind;
    ownerId: string;
    rules: HouseRules;
}): { code: string; screen: string } | "limited" | "full" {
    const own = [...rooms.values()].filter((room) => room.ownerId === input.ownerId);
    // The oldest one nobody watches makes way for the owner's next
    if (own.length >= PER_OWNER) {
        const unwatched = own.find((room) => !room.watchers.size);
        if (!unwatched) return "limited";
        closeRoom(unwatched.code);
    }
    if (rooms.size >= TOTAL_ROOMS) return "full";
    const game = games.createGame(input.kind, input.rules, randomInt(2 ** 31));
    if (weight() + game.weight > TOTAL_WEIGHT) return "full";
    const room: Room = {
        code: freeCode(),
        kind: input.kind,
        ownerId: input.ownerId,
        screenToken: newToken(),
        game,
        seats: new Map(),
        watchers: new Set(),
        timer: setInterval(() => tick(room), TICK_MS),
        last: Date.now(),
        owed: 0,
        emptySince: null,
        sweptAt: 0,
        touchedAt: Date.now(),
        away: []
    };
    room.timer.unref?.();
    rooms.set(room.code, room);
    return { code: room.code, screen: room.screenToken };
}

/** A seat in the room. An account holds one: coming back returns it. A `pad`
 *  is the same seat drawn as a controller. */
export function joinRoom(
    code: string,
    userId: string,
    name: string,
    hunter = false
): { token: string; kind: LiveKind; owner: boolean } | JoinRefusal {
    const room = rooms.get(code);
    if (!room) return "missing";
    const owner = room.ownerId === userId;
    for (const [token, held] of room.seats)
        if (held.userId === userId) return { token, kind: room.kind, owner };
    if (weight() >= TOTAL_WEIGHT) return "full";
    const seat = room.game.join(name, hunter);
    if (!seat) return "full";
    const token = newToken();
    room.seats.set(token, {
        seat,
        userId,
        name,
        seq: -1,
        recent: [],
        seenAt: Date.now(),
        pingedAt: null,
        stoodIn: false
    });
    room.touchedAt = Date.now();
    return { token, kind: room.kind, owner };
}

function held(code: string, token: string): { room: Room; seat: games.Seat | null } | null {
    const room = rooms.get(code);
    if (!room) return null;
    if (token === room.screenToken) return { room, seat: null };
    const found = room.seats.get(token);
    return found ? { room, seat: found.seat } : null;
}

export function leaveRoom(code: string, token: string): boolean {
    const found = held(code, token);
    if (!found) return false;
    const { room, seat } = found;
    // The room's owner ending their seat, or its TV, ends the room
    if (!seat || room.seats.get(token)?.userId === room.ownerId) {
        closeRoom(code);
        return true;
    }
    room.game.leave(seat);
    room.seats.delete(token);
    for (const watcher of room.watchers)
        if (watcher.token === token) {
            room.watchers.delete(watcher);
            watcher.end();
        }
    return true;
}

export function watchRoom(code: string, listener: Listener): (() => void) | null {
    const found = held(code, listener.token);
    if (!found) return null;
    const { room, seat } = found;
    const same = [...room.watchers].filter((each) => each.token === listener.token);
    // A newer tab takes over the oldest stream of its seat
    if (same.length >= STREAMS_PER_SEAT) {
        room.watchers.delete(same[0]!);
        same[0]!.end();
    }
    if (room.watchers.size >= STREAMS_PER_ROOM) return null;
    // A new stream starts unheard: the last screen's silence is not its own
    const own = room.seats.get(listener.token);
    if (own) own.pingedAt = null;
    const watcher: Watcher = { ...listener, frame: room.game.viewer(seat) };
    room.watchers.add(watcher);
    watcher.send(frameFor(room, watcher));
    return () => void room.watchers.delete(watcher);
}

export type InputResult = "ok" | "missing" | "limited" | "refused";

export function inputRoom(
    code: string,
    token: string,
    seq: number,
    input: LiveInput & { again?: boolean; ping?: boolean }
): InputResult {
    const room = rooms.get(code);
    const seat = room?.seats.get(token);
    if (!room || !seat?.seat) return "missing";
    const now = Date.now();
    seat.recent = seat.recent.filter((at) => now - at < 1_000);
    if (seat.recent.length >= INPUTS_PER_SECOND) return "limited";
    seat.recent.push(now);
    // A ping says the screen is there, and steers nothing
    if (input.ping) {
        seat.pingedAt = now;
        return "ok";
    }
    // One that arrives after a newer one is stale, not an error
    if (seq <= seat.seq) return "ok";
    seat.seq = seq;
    room.touchedAt = now;
    if (input.again) {
        if (!room.game.over()) return "refused";
        room.game.again();
        return "ok";
    }
    room.game.input(seat.seat, input);
    return "ok";
}

/** What an invite card may say about a room, or null once it has ended. */
export function liveRoom(code: string): { kind: LiveKind; ownerId: string } | null {
    const room = rooms.get(code);
    return room ? { kind: room.kind, ownerId: room.ownerId } : null;
}

/** Whether this is the screen's place in a room this account opened. */
export function hostsRoom(code: string, token: string, userId: string): LiveKind | null {
    const room = rooms.get(code);
    return room && room.screenToken === token && room.ownerId === userId ? room.kind : null;
}

/** Test seam: every room closed. */
export function closeAllRooms(): void {
    for (const code of [...rooms.keys()]) closeRoom(code);
}
