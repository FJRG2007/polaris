/**
 * The matches played across devices. The server holds each one and is the only
 * thing that changes it: a phone sends what it wants to do and is shown what it
 * may see.
 *
 * Nothing is stored: a match lives in this process for as long as it is played,
 * like a phone pad. The registry is held on a `Symbol.for` key so a reloaded
 * app bundle does not strand the open matches.
 */

import * as engine from "./engine";
import * as presence from "./presence";
import { timeoutTurn } from "./turn-timeout";
import type { ColorWish } from "./colors";
import { triviaBank } from "./trivia/bank";
import { readyQuiz } from "./trivia/bank/ready-made";
import type { ReadyQuiz } from "./trivia/ready-options";
import * as progress from "../progress/round";
import { knows } from "./draw/game";
import type { InkChange, InkOp } from "./draw/ink";
import type { Level } from "./ai";
import { THINK_MS, computerAction, thinkMs } from "./computer";
import { isRaceKind } from "./race/rules";
import { thinkInSlices } from "./chess/bot";
import * as chessGame from "./chess/game";
import * as chessBoard from "./chess/board";
import type { ChessStrength } from "./chess/options";
import { randomBytes, randomInt } from "node:crypto";
import { CODE_ALPHABET, CODE_LENGTH } from "./schema";
import type { HouseRules } from "./rules/options";
import type { Action, PartyKind, Quiz, Reaction } from "./schema";

/** How long a match nobody does anything in is kept. */
export const IDLE_MS = 2 * 60 * 60_000;
const PER_OWNER = 4;
const TOTAL = 500;
/** The question images all matches together may keep in memory. */
export const MAX_HELD_CHARS = 256 * 1024 * 1024;
/** A match nobody watches makes way for a new one after this long. */
export const ABANDONED_MS = 5 * 60_000;
/** Actions one player may send in a second. */
const ACTIONS_PER_SECOND = 10;
/** The longest any seat is held before its player counts as walked out. */
export const GONE_MS = presence.CASUAL_HOLD_MS;
/** How often the seats of those who dropped are looked at. */
const SWEEP_MS = 1_000;
/** Streams one seat may hold: a duplicated tab shares its token. */
const STREAMS_PER_SEAT = 4;
/** Chat lines and reactions one seat may send, and a whole match may pass on,
 *  in ten seconds. */
const TALK_WINDOW_MS = 10_000;
const TEXTS_PER_SEAT = 5;
const REACTIONS_PER_SEAT = 8;
const TALK_PER_MATCH = 40;
/** A drawing game is played by typing, so it may say more. */
const GUESSES_PER_SEAT = 12;
const GUESSES_PER_MATCH = 120;
/** Canvas changes a drawer may send in a second, counted apart. */
const INK_PER_SECOND = 20;
/** The lines a screen that opens late is shown. */
export const CHAT_HISTORY = 30;
/** Changes closer together than this reach the screens as one. */
const BROADCAST_MS = 60;
/** The same while only the count of players or answers moves, which in a full
 *  room is many times a second. */
const QUIET_BROADCAST_MS = 400;

export type ChatMessage = {
    readonly id: number;
    readonly playerId: string;
    readonly name: string;
} & ({ readonly text: string } | { readonly reaction: Reaction });

/** The dashboard's conversation for a match whose seats all have accounts. */
export interface MatchRooms {
    open(code: string, userIds: readonly string[]): Promise<string>;
    add(channelId: string, userId: string): Promise<void>;
    remove(channelId: string, userId: string): Promise<void>;
    close(channelId: string): Promise<void>;
}

/** Where a finished match's results go, one per account that played it. */
export type MatchRecorder = (result: progress.MatchResult) => Promise<void>;

// Loaded when a match ends, so holding matches needs no database
const recordProgress: MatchRecorder = async (result) =>
    (await import("../progress/record")).recordMatch(result);

export type PartyEvent =
    | { type: "view"; view: engine.MatchView }
    | { type: "chat"; message: ChatMessage }
    | { type: "history"; messages: readonly ChatMessage[] }
    /** The whole drawing so far, to a stream that just opened. */
    | { type: "canvas"; turn: number; ops: readonly InkOp[] }
    /** One change to it. */
    | { type: "ink"; turn: number; change: InkChange }
    /** How the seats talk: the chat's own conversation (`guests` false, null
     *  until a second account is seated), or lines between seats. */
    | { type: "room"; guests: boolean; channelId: string | null }
    | { type: "closed" };

interface Listener {
    readonly token: string;
    readonly send: (event: PartyEvent) => void;
    readonly end: () => void;
}

interface Entry {
    readonly code: string;
    /** Whether somebody may join: false for one person's own match against the
     *  computer, opened by someone who may not play with others. */
    readonly shared: boolean;
    readonly ownerId: string;
    readonly hostToken: string;
    /** The host's place for a screen that only shows the match (a TV): it runs
     *  it and never holds the opener's seat. */
    readonly screenToken: string;
    /** Whether somebody without an account may take a seat. */
    readonly guests: boolean;
    /** Null where the match has no conversation: guests may sit, or a quiz. */
    readonly rooms: MatchRooms | null;
    /** The account behind each seat token that has one. */
    readonly accounts: Map<string, string>;
    /** The account each player is, for progress; a guest has none. */
    readonly people: Map<string, string>;
    readonly record: MatchRecorder;
    /** The round being played, for its result. */
    round: progress.Round | null;
    channelId: string | null;
    /** The conversation's writes, one after another. */
    roomWork: Promise<void>;
    /** What its questions were made from, to make them again in another language. */
    readonly source: { readonly quiz: Quiz | null; readonly ready?: ReadyQuiz };
    /** How much its quiz weighs in memory. */
    readonly held: number;
    match: engine.Match;
    /** Each player's token, and which player it is. */
    readonly players: Map<string, string>;
    readonly listeners: Set<Listener>;
    /** When each seat token lost its last stream, or fell silent. */
    readonly away: Map<string, number>;
    /** When each seat token last answered a ping, for the screens that do. */
    readonly seen: Map<string, number>;
    /** The players whose absence the screens are showing. */
    readonly absent: Map<string, { since: number; expired: boolean }>;
    /** The players whose seat the computer is playing until they return. */
    readonly standIns: Set<string>;
    sweeping: ReturnType<typeof setInterval> | null;
    readonly recent: Map<string, number[]>;
    /** When each seat last wrote and reacted, and the whole match did. */
    readonly talk: Map<string, number[]>;
    readonly messages: ChatMessage[];
    /** The lines only some players may read, by line id. */
    readonly whispers: Map<number, ReadonlySet<string>>;
    said: number;
    clock: ReturnType<typeof setTimeout> | null;
    /** The seats the computer plays, and how well. */
    readonly computers: Map<string, Level>;
    /** The computer's next move, while it "thinks". */
    thinking: ReturnType<typeof setTimeout> | null;
    pending: { timer: ReturnType<typeof setTimeout>; at: number } | null;
    /** Drops the match once nobody has done anything in it for long. */
    idle: ReturnType<typeof setTimeout> | null;
    touchedAt: number;
}

const KEY = Symbol.for("polaris.arcade.party-matches");
const store = globalThis as unknown as Record<symbol, Map<string, Entry> | undefined>;
const matches: Map<string, Entry> = (store[KEY] ??= new Map());

const token = () => randomBytes(16).toString("hex");
/** Dice nobody can guess. */
const fair = () => randomInt(0, 2 ** 32) / 2 ** 32;

const isHost = (entry: Entry, held: string) =>
    held === entry.hostToken || held === entry.screenToken;

/** The player a shared device is passed to: none once the question closes, when
 *  its screen belongs to the whole room. */
function holderOf(match: engine.Match): string | null {
    return match.phase === "question" ? (match.trivia?.eligible[match.answering] ?? null) : null;
}

function actorFor(entry: Entry, held: string): engine.Actor | null {
    const host = isHost(entry, held);
    const shared = entry.match.turns && host;
    const playerId = shared ? holderOf(entry.match) : (entry.players.get(held) ?? null);
    return host || playerId ? { host, playerId } : null;
}

/** The view as it goes over the wire: an image as an address, not its bytes,
 *  which answers only a seat of this match. */
function viewOf(entry: Entry, actor: engine.Actor, held: string): engine.MatchView {
    const seen = engine.viewFor(entry.match, actor, Date.now());
    // Each signed-in player's face, drawn from their account
    const view = {
        ...seen,
        players: seen.players.map((player) => {
            const account = entry.people.get(player.id);
            const gone = entry.absent.get(player.id);
            if (!account && !gone) return player;
            const away = gone && {
                leftMs: Math.max(0, gone.since + presence.holdMs(entry.match.kind) - Date.now()),
                standIn: entry.standIns.has(player.id)
            };
            return { ...player, ...(account ? { account } : {}), ...(away ? { away } : {}) };
        })
    };
    // The drawing travels as its changes, never with the view
    if (view.draw) return { ...view, draw: { ...view.draw, ops: [] } };
    if (!view.question?.image) return view;
    const image = `/api/arcade/party/${entry.code}/image/${view.question.index}?token=${held}`;
    return { ...view, question: { ...view.question, image } };
}

function deliver(listener: Listener, event: PartyEvent) {
    try {
        listener.send(event);
    } catch {
        // One dead stream never stops the rest
    }
}

function broadcast(entry: Entry, wait = BROADCAST_MS) {
    const at = Date.now() + wait;
    if (entry.pending) {
        if (entry.pending.at <= at) return;
        clearTimeout(entry.pending.timer);
    }
    const timer = setTimeout(() => {
        entry.pending = null;
        for (const listener of entry.listeners) {
            const actor = actorFor(entry, listener.token);
            if (actor)
                deliver(listener, { type: "view", view: viewOf(entry, actor, listener.token) });
        }
    }, wait);
    entry.pending = { timer, at };
}

/** Sets the alarm that closes the question now open, if one is. */
function wind(entry: Entry) {
    if (entry.clock) clearTimeout(entry.clock);
    entry.clock = null;
    const { deadline: closes, turnDue } = entry.match;
    // A quiz question's time, a board game's clock, or the turn timer
    const due = [closes, turnDue].filter((at) => at !== null);
    if (!due.length) return;
    const deadline = Math.min(...due);
    entry.clock = setTimeout(
        () => {
            const now = Date.now();
            const next = engine.tick(entry.match, now, fair) ?? timeoutTurn(entry.match, now, fair);
            if (next) advance(entry, next);
            wind(entry);
            broadcast(entry);
            think(entry);
        },
        Math.max(0, deadline - Date.now())
    );
}

/** Whether all that changed is how many are in the room or have answered. */
function onlyCounts(before: engine.Match, after: engine.Match): boolean {
    return (
        engine.isAsking(after.kind) &&
        (after.phase === "lobby" || after.phase === "question") &&
        after.phase === before.phase &&
        after.index === before.index
    );
}

function touch(entry: Entry) {
    entry.touchedAt = Date.now();
    if (entry.idle) clearTimeout(entry.idle);
    entry.idle = setTimeout(() => {
        walkOut(entry, null, true);
        drop(entry.code);
    }, IDLE_MS);
    entry.idle.unref?.();
}

/** Puts the match forward, recording its result where this ends it. */
function advance(entry: Entry, match: engine.Match) {
    const before = entry.match;
    entry.match = match;
    // A seat that missed too many turns is the computer's from now on
    for (const player of match.players)
        if (player.computer && !entry.computers.has(player.id))
            entry.computers.set(player.id, "easy");
    const seats = { accounts: entry.people, computers: entry.computers };
    const { round, results } = progress.follow(entry.round, before, match, seats, Date.now());
    entry.round = round;
    record(entry, results);
}

function record(entry: Entry, results: readonly progress.MatchResult[]) {
    for (const result of results)
        void entry
            .record(result)
            .catch((error: unknown) => console.warn("arcade: progress not recorded", error));
}

const streaming = (entry: Entry, held: string) =>
    [...entry.listeners].some((listener) => listener.token === held);

/** Whether a seat's screen is there: a stream open, and not silent. */
const present = (entry: Entry, held: string) => streaming(entry, held) && !entry.away.has(held);

/** Whether this player's screen has been gone for long enough to count. */
function isGone(entry: Entry, playerId: string): boolean {
    for (const [held, id] of entry.players) {
        if (id !== playerId) continue;
        const since = entry.away.get(held);
        return since !== undefined && Date.now() - since >= presence.holdMs(entry.match.kind);
    }
    return false;
}

function arm(entry: Entry) {
    if (entry.sweeping) return;
    entry.sweeping = setInterval(() => sweep(entry), SWEEP_MS);
    entry.sweeping.unref?.();
}

/** Whether a person other than `playerId` is at their screen to see it. */
const watchedBy = (entry: Entry, playerId: string): boolean =>
    [...entry.players].some(
        ([held, id]) =>
            id !== playerId &&
            present(entry, held) &&
            entry.match.players.some((each) => each.id === id && !each.computer)
    );

/**
 * Looks at who has dropped from a running game. A casual seat is held and played
 * by the computer meanwhile; a duel waits a short while and is then forfeited.
 * Nothing is played or forfeited unless another person is there to see it: a
 * game whose people all left, or one alone against the computer, stands still.
 */
function sweep(entry: Entry) {
    const now = Date.now();
    for (const [held, at] of entry.seen)
        if (now - at >= presence.SILENT_MS && !entry.away.has(held)) entry.away.set(held, at);
    const { kind, phase } = entry.match;
    const running = (phase === "playing" || phase === "placing") && !engine.isAsking(kind);
    const competitive = presence.isCompetitive(kind);
    let changed = false;
    const gone = new Set<string>();
    for (const [held, playerId] of entry.players) {
        const since = entry.away.get(held);
        const player = entry.match.players.find((each) => each.id === playerId);
        if (!running || since === undefined || !player || player.computer) continue;
        if (now - since < presence.AWAY_GRACE_MS) continue;
        gone.add(playerId);
        const expired = now - since >= presence.holdMs(kind);
        const known = entry.absent.get(playerId);
        if (!known || known.expired !== expired) {
            entry.absent.set(playerId, { since, expired });
            changed = true;
        }
        const watched = watchedBy(entry, playerId);
        // Nobody but a person can draw, so a drawing game skips the turn instead
        const standIn =
            watched && !competitive && kind !== "draw" && entry.match.phase === "playing";
        if (standIn !== entry.standIns.has(playerId)) {
            if (standIn) entry.standIns.add(playerId);
            else entry.standIns.delete(playerId);
            changed = true;
        }
        if (!watched) continue;
        if (competitive && expired && progress.hasStarted(entry.match)) forfeitAway(entry, playerId);
        const skipped = engine.skipDrawer(entry.match, playerId, now);
        if (skipped) update(entry, skipped, false);
    }
    for (const playerId of [...entry.absent.keys(), ...entry.standIns])
        if (!gone.has(playerId)) {
            entry.absent.delete(playerId);
            entry.standIns.delete(playerId);
            changed = true;
        }
    if (changed) {
        broadcast(entry);
        think(entry);
    }
    if (entry.sweeping && !entry.away.size && !entry.seen.size) {
        clearInterval(entry.sweeping);
        entry.sweeping = null;
    }
}

/** The loss of a duel by whoever did not come back in time. */
function forfeitAway(entry: Entry, playerId: string) {
    const next = engine.forfeitSeat(entry.match, playerId, Date.now());
    if (!next) return;
    forfeitBy(entry, [playerId], next.phase === "over");
    update(entry, next, false);
}

/** A screen answering the server's ping: its player is still there. */
export function touchSeat(code: string, held: string): boolean {
    const entry = matches.get(code);
    if (!entry || !actorFor(entry, held)) return false;
    // Only a screen with a stream open is kept an eye on
    if (entry.players.has(held) && streaming(entry, held)) {
        entry.seen.set(held, Date.now());
        arm(entry);
        if (entry.away.delete(held)) sweep(entry);
    }
    return true;
}

/** The token of the seat an account already holds here, for it to come back to. */
export function seatOf(code: string, userId: string): string | null {
    const entry = matches.get(code);
    if (!entry) return null;
    for (const [held, playerId] of entry.players)
        if (
            entry.people.get(playerId) === userId &&
            entry.match.players.some((each) => each.id === playerId)
        )
            return held;
    return null;
}

/** A newcomer to a full casual table takes a seat whose hold ran out. */
function takeOver(entry: Entry, player: { id: string; name: string }): engine.Match | null {
    if (presence.isCompetitive(entry.match.kind)) return null;
    for (const [held, playerId] of entry.players) {
        if (!entry.absent.get(playerId)?.expired) continue;
        const players = entry.match.players.map((each) =>
            each.id === playerId ? { ...each, computer: true } : each
        );
        const next = engine.joinMatch({ ...entry.match, players }, player);
        if (!next || next.players.some((each) => each.id === playerId)) continue;
        forfeitBy(entry, [playerId], false);
        entry.players.delete(held);
        entry.accounts.delete(held);
        entry.away.delete(held);
        entry.seen.delete(held);
        entry.absent.delete(playerId);
        entry.standIns.delete(playerId);
        return next;
    }
    return null;
}

/**
 * Settles a running round somebody is walking out of, before the match forgets
 * them. `quitter` is the player whose own act this is, if it is one's: where
 * everyone else had already gone, it is they who walked out. Where nobody is
 * left, or nothing has been played, nothing is recorded.
 */
function walkOut(entry: Entry, quitter: string | null, ends: boolean) {
    const { round, match } = entry;
    if (!round || !progress.hasStarted(match)) return;
    const people = match.players.filter((each) => !each.computer).map((each) => each.id);
    if (people.length < 2) return;
    const others = people.filter((id) => id !== quitter);
    const gone = others.filter((id) => isGone(entry, id));
    let leavers: string[];
    if (quitter) leavers = gone.length === others.length ? others : [quitter];
    else leavers = gone.length < people.length ? gone : [];
    forfeitBy(entry, leavers, ends);
}

/** A loss for each of `leavers`. A quiz that goes on (`ends` false) keeps its
 *  round for those still in it. */
function forfeitBy(entry: Entry, leavers: readonly string[], ends: boolean) {
    const { round, match } = entry;
    if (!round || !leavers.length) return;
    const over = ends || !engine.isAsking(match.kind);
    const staying = match.players.filter((each) => !each.computer && !leavers.includes(each.id));
    const winner = over && staying.length === 1 ? staying[0]!.id : null;
    const seats = { accounts: entry.people, computers: entry.computers };
    record(entry, progress.forfeit(round, match, seats, leavers, winner, Date.now()));
    if (over) entry.round = null;
    else for (const id of leavers) round.left.add(id);
}

/** A host freeing a seat: one that walked out forfeits, one only just cut off
 *  settles nothing, and removing somebody still there is the host ending the
 *  game. A quiz's host may remove a player without either. */
function removed(entry: Entry, playerId: string) {
    const { round, match } = entry;
    if (!round || !progress.hasStarted(match)) return;
    const people = match.players.filter((each) => !each.computer);
    if (people.length < 2 || !people.some((each) => each.id === playerId)) return;
    if (isGone(entry, playerId)) return forfeitBy(entry, [playerId], false);
    const present = [...entry.players].some(
        ([held, id]) => id === playerId && streaming(entry, held)
    );
    const host = entry.players.get(entry.hostToken);
    if (present && !engine.isAsking(match.kind) && host) forfeitBy(entry, [host], false);
}

/** `played` is false for what is done in an absent player's name, which keeps no
 *  match alive. */
function update(entry: Entry, match: engine.Match, played = true) {
    const wait = onlyCounts(entry.match, match) ? QUIET_BROADCAST_MS : BROADCAST_MS;
    advance(entry, match);
    if (played) touch(entry);
    wind(entry);
    broadcast(entry, wait);
    think(entry);
}

/** Plays the computer's seat, a moment after it is due, from the match as it
 *  stands then: a move made meanwhile, or a rematch, is never answered twice. */
function think(entry: Entry) {
    if (entry.thinking || (!entry.computers.size && !entry.standIns.size)) return;
    if (entry.match.kind === "chess") return thinkChess(entry);
    const due = () => {
        const waiting = [];
        const stood = [...entry.standIns].map((id) => [id, "easy"] as const);
        for (const [playerId, level] of [...entry.computers, ...stood]) {
            const seat = entry.match.players.findIndex((each) => each.id === playerId);
            if (seat < 0) continue;
            const action = computerAction(entry.match, seat, level);
            if (action) waiting.push({ playerId, level, action });
        }
        // Several may be waiting at once in a race, and each gets its turn
        return waiting.length ? waiting[randomInt(0, waiting.length)]! : null;
    };
    const first = due();
    if (!first) return;
    entry.thinking = setTimeout(() => {
        entry.thinking = null;
        if (matches.get(entry.code) !== entry) return;
        const move = due();
        if (!move) return;
        const next = engine.act(
            entry.match,
            { host: false, playerId: move.playerId },
            move.action,
            Date.now(),
            fair
        );
        if (next) update(entry, next, !entry.standIns.has(move.playerId));
        // Frozen out of a race: it tries again, as nothing else would wake it
        else if (engine.isPuzzleKind(entry.match.kind)) think(entry);
    }, thinkMs(entry.match, first.level));
    entry.thinking.unref?.();
}

function onRoom(entry: Entry, work: (rooms: MatchRooms) => Promise<void>) {
    const { rooms } = entry;
    if (!rooms) return;
    // The match is played whatever becomes of its conversation
    entry.roomWork = entry.roomWork
        .then(() => work(rooms))
        .catch((error: unknown) => console.warn("arcade: match conversation failed", error));
}

/** Puts a newly seated account in the conversation, opening it on the second one. */
function enterRoom(entry: Entry, userId: string) {
    onRoom(entry, async (rooms) => {
        if (entry.channelId) return rooms.add(entry.channelId, userId);
        const ids = [...new Set([entry.ownerId, ...entry.accounts.values()])];
        if (ids.length < 2) return;
        entry.channelId = await rooms.open(entry.code, ids);
        for (const listener of entry.listeners) deliver(listener, roomEvent(entry));
    });
}

function roomEvent(entry: Entry): PartyEvent {
    return { type: "room", guests: entry.rooms === null, channelId: entry.channelId };
}

/** For tests: the conversation writes asked for so far. */
export function roomSettled(code: string): Promise<void> {
    return matches.get(code)?.roomWork ?? Promise.resolve();
}

/** The computer's seat in a chess match, where it is the one to move. */
function chessDue(match: engine.Match, computers: Map<string, Level>): string | null {
    const id = match.players[match.turn]?.id;
    return match.phase === "playing" && id && computers.has(id) ? id : null;
}

/** Searches in slices, so nobody else's request waits for a chess move, and
 *  plays it only if the game is still the one that was searched. */
function thinkChess(entry: Entry) {
    if (!chessDue(entry.match, entry.computers)) return;
    entry.thinking = setTimeout(async () => {
        const state = entry.match.chess;
        const playerId = chessDue(entry.match, entry.computers);
        const current = () => matches.get(entry.code) === entry && entry.match.chess === state;
        let move: number | null = null;
        try {
            if (state && playerId)
                move = await thinkInSlices(
                    state,
                    entry.match.rules.strength as ChessStrength,
                    current
                );
        } catch (error) {
            console.error("arcade: the chess computer failed", error);
            entry.thinking = null;
            return;
        }
        entry.thinking = null;
        if (matches.get(entry.code) !== entry) return;
        const next =
            move !== null && playerId && current()
                ? engine.act(
                      entry.match,
                      { host: false, playerId },
                      chessAnswer(move),
                      Date.now()
                  )
                : null;
        if (next) update(entry, next);
        // Taken back or started again while searching: the new position is due
        else if (!current()) think(entry);
    }, THINK_MS);
    entry.thinking.unref?.();
}

/** A searched move as the action a player would send. */
function chessAnswer(move: number): Extract<Action, { type: "move" }> {
    const promotion = chessBoard.promotionOf(move);
    const letter = (Object.keys(chessGame.PROMOTIONS) as chessGame.Promotion[]).find(
        (each) => chessGame.PROMOTIONS[each] === promotion
    );
    return {
        type: "move",
        move: chessBoard.fromOf(move) * 64 + chessBoard.toOf(move),
        ...(letter ? { promotion: letter } : {})
    };
}

function drop(code: string) {
    const entry = matches.get(code);
    if (!entry) return;
    matches.delete(code);
    onRoom(entry, async (rooms) => {
        if (entry.channelId) await rooms.close(entry.channelId);
    });
    if (entry.clock) clearTimeout(entry.clock);
    if (entry.thinking) clearTimeout(entry.thinking);
    if (entry.pending) clearTimeout(entry.pending.timer);
    if (entry.idle) clearTimeout(entry.idle);
    if (entry.sweeping) clearInterval(entry.sweeping);
    for (const listener of entry.listeners) {
        deliver(listener, { type: "closed" });
        listener.end();
    }
    entry.listeners.clear();
}

function weigh(quiz: Quiz | null): number {
    return quiz?.questions.reduce((sum, each) => sum + (each.image?.length ?? 0), 0) ?? 0;
}

/** Whether a match this heavy fits, dropping abandoned ones, oldest first, until
 *  it does. */
function makeRoom(held: number): boolean {
    const fits = () =>
        matches.size < TOTAL &&
        [...matches.values()].reduce((sum, each) => sum + each.held, held) <= MAX_HELD_CHARS;
    const abandoned = [...matches.values()]
        .filter((each) => !each.listeners.size && Date.now() - each.touchedAt > ABANDONED_MS)
        .sort((a, b) => a.touchedAt - b.touchedAt);
    while (!fits()) {
        const oldest = abandoned.shift();
        if (!oldest) return false;
        drop(oldest.code);
    }
    return true;
}

function freshCode(): string {
    for (;;) {
        const code = Array.from(
            { length: CODE_LENGTH },
            () => CODE_ALPHABET[randomInt(0, CODE_ALPHABET.length)]
        ).join("");
        if (!matches.has(code)) return code;
    }
}

/** Opens a match, or null where the instance holds too many. With `playAs` its
 *  opener is also its first player, on the same token. `screen` is for a device
 *  that shows the match without playing the opener's seat. */
export function openMatch(options: {
    kind: PartyKind;
    ownerId: string;
    quiz: Quiz | null;
    guests: boolean;
    playAs: string | null;
    rooms?: MatchRooms;
    /** Checked by whoever opens it; the standard ones where left out. */
    rules?: HouseRules;
    /** The language of the trivia wheel's built-in questions. */
    locale?: string;
    /** Set where the quiz is a ready-made one. */
    ready?: ReadyQuiz;
    /** Everyone playing the wheel on this one device, which starts it at once. */
    names?: readonly string[];
    /** The color the one opening it plays, where they chose. */
    color?: ColorWish;
    /** The computer takes every other seat at once: one person's own match. */
    computer?: { level: Level; name: string };
    /** Whether a person who arrives may take the computer's seat. */
    shared?: boolean;
    /** A level of the Twin cards path, which the opener plays alone. */
    level?: number;
    record?: MatchRecorder;
}): { code: string; token: string; screen: string } | null {
    const owned = [...matches.values()].filter((each) => each.ownerId === options.ownerId);
    // The owner's oldest makes way: an abandoned tab leaves one behind
    if (owned.length >= PER_OWNER && owned[0]) {
        walkOut(owned[0], owned[0].players.get(owned[0].hostToken) ?? null, true);
        drop(owned[0].code);
    }
    const held = weigh(options.quiz);
    if (!makeRoom(held)) return null;
    const entry: Entry = {
        code: freshCode(),
        ownerId: options.ownerId,
        hostToken: token(),
        screenToken: token(),
        guests: options.guests,
        // Only a match opened against the computer is anybody's own
        shared: options.computer === undefined || (options.shared ?? false),
        // A drawing game's lines pass through here, where the word is kept out of them
        rooms:
            options.guests || engine.isAsking(options.kind) || options.kind === "draw"
                ? null
                : (options.rooms ?? null),
        accounts: new Map(),
        people: new Map(),
        record: options.record ?? recordProgress,
        round: null,
        channelId: null,
        roomWork: Promise.resolve(),
        held,
        source: { quiz: options.quiz, ready: options.ready },
        match: engine.createMatch(options.kind, {
            quiz: options.quiz,
            rules: options.rules,
            drawColors: true,
            level: options.level,
            locale: options.locale,
            turns: Boolean(options.names),
            bank:
                options.kind === "trivia"
                    ? triviaBank(options.locale, options.quiz)
                    : undefined
        }),
        players: new Map(),
        listeners: new Set(),
        away: new Map(),
        seen: new Map(),
        absent: new Map(),
        standIns: new Set(),
        sweeping: null,
        recent: new Map(),
        talk: new Map(),
        messages: [],
        whispers: new Map(),
        said: 0,
        clock: null,
        computers: new Map(),
        thinking: null,
        pending: null,
        idle: null,
        touchedAt: Date.now()
    };
    if (options.names) {
        for (const name of options.names)
            entry.match = engine.joinMatch(entry.match, { id: token(), name }) ?? entry.match;
        const host = { host: true, playerId: null };
        const started = engine.act(entry.match, host, { type: "start" }, Date.now(), fair);
        if (!started) return null;
        entry.match = started;
    } else if (options.playAs) {
        const id = token();
        const joined = engine.joinMatch(entry.match, {
            id,
            name: options.playAs,
            color: options.color
        });
        if (joined) {
            const before = entry.match;
            entry.match = joined;
            entry.players.set(entry.hostToken, id);
            entry.people.set(id, options.ownerId);
            // A table of one starts as its opener sits down, so its round does too
            const seats = { accounts: entry.people, computers: entry.computers };
            entry.round = progress.follow(null, before, joined, seats, Date.now()).round;
        }
    }
    const asked = options.ready?.language ?? options.locale;
    if (options.kind === "trivia" || options.ready)
        entry.match.contentLanguage = asked?.toLowerCase().startsWith("es") ? "es" : "en";
    matches.set(entry.code, entry);
    if (options.computer) {
        seatComputers(entry, options.computer);
        // Short of a full hall, so nothing has started it
        if (options.kind === "bingo" && entry.match.phase === "lobby")
            actInMatch(entry.code, entry.hostToken, { type: "start" });
    }
    touch(entry);
    return { code: entry.code, token: entry.hostToken, screen: entry.screenToken };
}

export function matchInfo(code: string): { kind: PartyKind; guests: boolean } | null {
    const entry = matches.get(code);
    return entry ? { kind: entry.match.kind, guests: entry.guests } : null;
}

function seatComputers(entry: Entry, computer: { level: Level; name: string }) {
    const { kind, rules } = entry.match;
    // A bingo hall takes many; against the computer, the rules say how many
    const seats = kind === "bingo" ? Number(rules.players) : engine.maxPlayers(entry.match);
    for (let number = 1; entry.match.players.length < seats; number += 1) {
        const name = seats > 2 ? `${computer.name} ${number}` : computer.name;
        const action = { type: "computer" as const, level: computer.level, name };
        if (!seatComputer(entry, { host: true, playerId: null }, action)) return;
    }
}

/** What a chat invite to a match is checked against, or null once it is gone or
 *  its game is over. */
export function liveMatch(
    code: string
): { kind: PartyKind; guests: boolean; ownerId: string } | null {
    const entry = matches.get(code);
    if (!entry || entry.match.phase === "over") return null;
    return { kind: entry.match.kind, guests: entry.guests, ownerId: entry.ownerId };
}

/** The kind of the running match this person opened and holds the host token of, or null. */
export function hostsMatch(code: string, held: string, ownerId: string): PartyKind | null {
    const entry = matches.get(code);
    return entry && isHost(entry, held) && entry.ownerId === ownerId ? entry.match.kind : null;
}

export function joinByCode(
    code: string,
    name: string,
    userId?: string,
    /** The account progress is recorded for, where it differs from the chat's. */
    recordAs = userId
): { token: string } | "missing" | "full" | "taken" {
    const entry = matches.get(code);
    if (!entry) return "missing";
    const id = token();
    // One person's own match against the computer stays theirs
    const next = entry.shared
        ? (engine.joinMatch(entry.match, { id, name }) ?? takeOver(entry, { id, name }))
        : null;
    if (!next) {
        const lower = name.toLocaleLowerCase();
        return entry.match.players.some((each) => each.name.toLocaleLowerCase() === lower)
            ? "taken"
            : "full";
    }
    const held = token();
    entry.players.set(held, id);
    if (recordAs) entry.people.set(id, recordAs);
    update(entry, next);
    if (userId) {
        entry.accounts.set(held, userId);
        enterRoom(entry, userId);
    }
    return { token: held };
}

export function actInMatch(
    code: string,
    held: string,
    action: Action
): "ok" | "missing" | "refused" | "limited" {
    const entry = matches.get(code);
    const actor = entry && actorFor(entry, held);
    if (!entry || !actor) return "missing";
    const now = Date.now();
    const recent = (entry.recent.get(held) ?? []).filter((at) => now - at < 1000);
    if (action.type === "ink") return ink(entry, actor, held, action, now);
    if (recent.length >= ACTIONS_PER_SECOND) return "limited";
    entry.recent.set(held, [...recent, now]);
    if (action.type === "computer") return seatComputer(entry, actor, action) ? "ok" : "refused";
    if (action.type === "chat" || action.type === "react") return talk(entry, actor, action, now);
    if (action.type === "language" && engine.isAsking(entry.match.kind))
        return swapLanguage(entry, actor, action.language) ? "ok" : "refused";
    const next = engine.act(entry.match, actor, action, now, fair);
    if (!next) return "refused";
    if (action.type === "leave") walkOut(entry, actor.playerId, false);
    if (action.type === "kick") removed(entry, action.playerId);
    // Between two the result says who lost; at a fuller table it is settled now,
    // as the round goes on with a computer in the seat
    if (action.type === "resign" && next.phase !== "over" && actor.playerId && entry.round) {
        const seats = { accounts: entry.people, computers: entry.computers };
        const leavers = [actor.playerId];
        record(entry, progress.forfeit(entry.round, entry.match, seats, leavers, null, now));
        entry.round.left.add(actor.playerId);
    }
    update(entry, next);
    const freed =
        action.type === "kick" ? action.playerId : action.type === "leave" ? actor.playerId : null;
    if (freed) {
        entry.computers.delete(freed);
        for (const [other, playerId] of entry.players) {
            if (playerId !== freed) continue;
            entry.players.delete(other);
            entry.away.delete(other);
            entry.seen.delete(other);
            const userId = entry.accounts.get(other);
            entry.accounts.delete(other);
            // Out of the conversation once no seat of theirs is left
            if (
                userId &&
                userId !== entry.ownerId &&
                ![...entry.accounts.values()].includes(userId)
            )
                onRoom(entry, async (rooms) => {
                    if (entry.channelId) await rooms.remove(entry.channelId, userId);
                });
            for (const listener of entry.listeners) {
                if (listener.token !== other) continue;
                deliver(listener, { type: "closed" });
                listener.end();
            }
        }
    }
    return "ok";
}

/** The built-in questions made again in `language`, between games only. */
function swapLanguage(entry: Entry, actor: engine.Actor, language: "auto" | "en" | "es"): boolean {
    const { match, source } = entry;
    if (!actor.host || language === "auto" || !match.contentLanguage) return false;
    if (match.phase !== "lobby" && match.phase !== "over") return false;
    const next = { ...match, contentLanguage: language, locale: language };
    if (match.trivia)
        next.trivia = { ...match.trivia, bank: triviaBank(language, source.quiz), used: [] };
    else if (source.ready) next.quiz = readyQuiz(language, source.ready);
    update(entry, next);
    return true;
}

/** A change to the drawing, passed on as itself: no view is sent again. */
function ink(
    entry: Entry,
    actor: engine.Actor,
    held: string,
    action: Extract<Action, { type: "ink" }>,
    now: number
): "ok" | "refused" | "limited" {
    const key = `ink:${held}`;
    const recent = (entry.recent.get(key) ?? []).filter((at) => now - at < 1000);
    if (recent.length >= INK_PER_SECOND) return "limited";
    entry.recent.set(key, [...recent, now]);
    const next = engine.act(entry.match, actor, action, now);
    if (!next) return "refused";
    advance(entry, next);
    touch(entry);
    const event = { type: "ink" as const, turn: action.turn, change: action.change };
    for (const listener of entry.listeners) deliver(listener, event);
    return "ok";
}

/** Whether this stream may read a line. */
function mayRead(entry: Entry, held: string, id: number): boolean {
    const only = entry.whispers.get(id);
    if (!only) return true;
    const actor = actorFor(entry, held);
    return Boolean(actor?.playerId && only.has(actor.playerId));
}

/** Passes a player's line or reaction to every screen of the match, under the
 *  name they are seated by: nothing the sender writes names them. */
function talk(
    entry: Entry,
    actor: engine.Actor,
    action: Extract<Action, { type: "chat" | "react" }>,
    now: number
): "ok" | "refused" | "limited" {
    const player = entry.match.players.find((each) => each.id === actor.playerId);
    // None in a quiz, where one line would hand the whole room the answer
    if (!player || engine.isAsking(entry.match.kind)) return "refused";
    const within = (key: string) =>
        (entry.talk.get(key) ?? []).filter((at) => now - at < TALK_WINDOW_MS);
    const mine = `${action.type}:${player.id}`;
    const sent = within(mine);
    const all = within("all");
    const drawing = entry.match.kind === "draw";
    const texts = drawing ? GUESSES_PER_SEAT : TEXTS_PER_SEAT;
    const most = action.type === "chat" ? texts : REACTIONS_PER_SEAT;
    const room = drawing ? GUESSES_PER_MATCH : TALK_PER_MATCH;
    if (sent.length >= most || all.length >= room) return "limited";
    entry.talk.set(mine, [...sent, now]);
    entry.talk.set("all", [...all, now]);
    const message: ChatMessage = {
        id: ++entry.said,
        playerId: player.id,
        name: player.name,
        ...(action.type === "chat" ? { text: action.text } : { reaction: action.reaction })
    };
    // A line that gives the word away is read only by those who know it
    if (drawing && action.type === "chat") {
        const { open, next } = engine.guessWord(entry.match, player.id, action.text, now);
        if (next) update(entry, next);
        const state = entry.match.draw;
        if (!open && state) {
            const readers = entry.match.players.filter((each) => knows(state, each.id));
            entry.whispers.set(message.id, new Set([player.id, ...readers.map((each) => each.id)]));
        }
    }
    // A reaction is of the moment: only written lines are kept
    if ("text" in message) {
        entry.messages.push(message);
        if (entry.messages.length > CHAT_HISTORY)
            entry.whispers.delete(entry.messages.shift()!.id);
    }
    touch(entry);
    for (const listener of entry.listeners)
        if (mayRead(entry, listener.token, message.id))
            deliver(listener, { type: "chat", message });
    return "ok";
}

/** The host puts the computer in the empty seat of a board game waiting for a player. */
function seatComputer(
    entry: Entry,
    actor: engine.Actor,
    action: Extract<Action, { type: "computer" }>
): boolean {
    if (!actor.host || engine.isAsking(entry.match.kind) || entry.match.phase !== "lobby")
        return false;
    // Nobody but a person can draw, or guess a drawing
    if (entry.match.kind === "draw") return false;
    // A race and a card table have room for several; the other games take one
    const { kind } = entry.match;
    const several = isRaceKind(kind) || engine.isCardKind(kind) || engine.isTableKind(kind);
    if (entry.computers.size > 0 && !several) return false;
    const id = token();
    const next = engine.joinMatch(entry.match, { id, name: action.name, computer: true });
    if (!next) return false;
    entry.computers.set(id, action.level);
    update(entry, next);
    return true;
}

/** The host ends the match for everyone. */
export function closeMatch(code: string, held: string): boolean {
    const entry = matches.get(code);
    if (!entry || !isHost(entry, held)) return false;
    walkOut(entry, entry.players.get(held) ?? null, true);
    drop(code);
    return true;
}

export function watchMatch(
    code: string,
    held: string,
    send: (event: PartyEvent) => void,
    end: () => void
): (() => void) | null {
    const entry = matches.get(code);
    const actor = entry && actorFor(entry, held);
    if (!entry || !actor) return null;
    // Past the cap the oldest makes way, so one token cannot pile up streams
    const open = [...entry.listeners].filter((other) => other.token === held);
    if (open.length >= STREAMS_PER_SEAT && open[0]) {
        entry.listeners.delete(open[0]);
        open[0].end();
    }
    const listener: Listener = { token: held, send, end };
    entry.listeners.add(listener);
    entry.away.delete(held);
    entry.seen.delete(held);
    // Back in their seat before their first view is drawn
    if (entry.sweeping) sweep(entry);
    send({ type: "view", view: viewOf(entry, actor, held) });
    if (!engine.isAsking(entry.match.kind)) send(roomEvent(entry));
    const state = entry.match.draw;
    if (state) send({ type: "canvas", turn: state.turn, ops: state.ops });
    const lines = entry.messages.filter((line) => mayRead(entry, held, line.id));
    if (lines.length) send({ type: "history", messages: lines });
    return () => {
        if (!entry.listeners.delete(listener) || streaming(entry, held)) return;
        // A screen already silent has been gone since its last answer
        if (!entry.away.has(held)) entry.away.set(held, Date.now());
        entry.seen.delete(held);
        if (matches.get(code) === entry) arm(entry);
    };
}

/** Whether this token still holds a seat, or the host's place, in the match. */
export function holdsSeat(code: string, held: string): boolean {
    const entry = matches.get(code);
    return Boolean(entry && actorFor(entry, held));
}

/** A question's image, to a seat of its match, only once it has been asked. */
export function matchImage(code: string, held: string, index: number): string | null {
    const entry = matches.get(code);
    if (!entry || !actorFor(entry, held)) return null;
    const { match } = entry;
    if (match.phase === "lobby" || index > match.index) return null;
    return match.quiz?.questions[index]?.image ?? null;
}

/** For tests: forgets every match. */
export function resetMatches() {
    for (const code of [...matches.keys()]) drop(code);
}
