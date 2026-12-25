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
import { randomBytes, randomInt } from "node:crypto";
import { CODE_ALPHABET, CODE_LENGTH, type Action, type PartyKind, type Quiz } from "./schema";

/** How long a match nobody does anything in is kept. */
export const IDLE_MS = 2 * 60 * 60_000;
const PER_OWNER = 4;
const TOTAL = 500;
/** Actions one player may send in a second. */
const ACTIONS_PER_SECOND = 10;
/** Streams one seat may hold: a duplicated tab shares its token. */
const STREAMS_PER_SEAT = 4;
/** Changes closer together than this reach the screens as one. */
const BROADCAST_MS = 60;

export type PartyEvent = { type: "view"; view: engine.MatchView } | { type: "closed" };

interface Listener {
    readonly token: string;
    readonly send: (event: PartyEvent) => void;
    readonly end: () => void;
}

interface Entry {
    readonly code: string;
    readonly ownerId: string;
    readonly hostToken: string;
    /** Whether somebody without an account may take a seat. */
    readonly guests: boolean;
    match: engine.Match;
    /** Each player's token, and which player it is. */
    readonly players: Map<string, string>;
    readonly listeners: Set<Listener>;
    readonly recent: Map<string, number[]>;
    clock: ReturnType<typeof setTimeout> | null;
    pending: ReturnType<typeof setTimeout> | null;
    touchedAt: number;
}

const KEY = Symbol.for("polaris.arcade.party-matches");
const store = globalThis as unknown as Record<symbol, Map<string, Entry> | undefined>;
const matches: Map<string, Entry> = (store[KEY] ??= new Map());

const token = () => randomBytes(16).toString("hex");

function actorFor(entry: Entry, held: string): engine.Actor | null {
    const host = held === entry.hostToken;
    const playerId = entry.players.get(held) ?? null;
    return host || playerId ? { host, playerId } : null;
}

/** The view as it goes over the wire: an image as an address, not its bytes. */
function viewOf(entry: Entry, actor: engine.Actor): engine.MatchView {
    const view = engine.viewFor(entry.match, actor, Date.now());
    if (!view.question?.image) return view;
    const image = `/api/arcade/party/${entry.code}/image/${view.question.index}`;
    return { ...view, question: { ...view.question, image } };
}

function deliver(listener: Listener, event: PartyEvent) {
    try {
        listener.send(event);
    } catch {
        // One dead stream never stops the rest
    }
}

function broadcast(entry: Entry) {
    if (entry.pending) return;
    entry.pending = setTimeout(() => {
        entry.pending = null;
        for (const listener of entry.listeners) {
            const actor = actorFor(entry, listener.token);
            if (actor) deliver(listener, { type: "view", view: viewOf(entry, actor) });
        }
    }, BROADCAST_MS);
}

/** Sets the alarm that closes the question now open, if one is. */
function wind(entry: Entry) {
    if (entry.clock) clearTimeout(entry.clock);
    entry.clock = null;
    const { deadline, phase } = entry.match;
    if (phase !== "question" || deadline === null) return;
    entry.clock = setTimeout(
        () => {
            const next = engine.tick(entry.match, Date.now());
            if (next) entry.match = next;
            wind(entry);
            broadcast(entry);
        },
        Math.max(0, deadline - Date.now())
    );
}

function update(entry: Entry, match: engine.Match) {
    entry.match = match;
    entry.touchedAt = Date.now();
    wind(entry);
    broadcast(entry);
}

function drop(code: string) {
    const entry = matches.get(code);
    if (!entry) return;
    matches.delete(code);
    if (entry.clock) clearTimeout(entry.clock);
    if (entry.pending) clearTimeout(entry.pending);
    for (const listener of entry.listeners) {
        deliver(listener, { type: "closed" });
        listener.end();
    }
    entry.listeners.clear();
}

function sweep(now = Date.now()) {
    for (const entry of matches.values()) if (now - entry.touchedAt > IDLE_MS) drop(entry.code);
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
 *  opener is also its first player, on the same token. */
export function openMatch(options: {
    kind: PartyKind;
    ownerId: string;
    quiz: Quiz | null;
    guests: boolean;
    playAs: string | null;
}): { code: string; token: string } | null {
    sweep();
    const owned = [...matches.values()].filter((each) => each.ownerId === options.ownerId);
    // The owner's oldest makes way: an abandoned tab leaves one behind
    if (owned.length >= PER_OWNER && owned[0]) drop(owned[0].code);
    if (matches.size >= TOTAL) return null;
    const entry: Entry = {
        code: freshCode(),
        ownerId: options.ownerId,
        hostToken: token(),
        guests: options.guests,
        match: engine.createMatch(options.kind, { quiz: options.quiz }),
        players: new Map(),
        listeners: new Set(),
        recent: new Map(),
        clock: null,
        pending: null,
        touchedAt: Date.now()
    };
    if (options.playAs) {
        const id = token();
        const joined = engine.joinMatch(entry.match, { id, name: options.playAs });
        if (joined) {
            entry.match = joined;
            entry.players.set(entry.hostToken, id);
        }
    }
    matches.set(entry.code, entry);
    return { code: entry.code, token: entry.hostToken };
}

export function matchInfo(code: string): { kind: PartyKind; guests: boolean } | null {
    sweep();
    const entry = matches.get(code);
    return entry ? { kind: entry.match.kind, guests: entry.guests } : null;
}

export function joinByCode(
    code: string,
    name: string
): { token: string } | "missing" | "full" | "taken" {
    const entry = matches.get(code);
    if (!entry) return "missing";
    const id = token();
    const next = engine.joinMatch(entry.match, { id, name });
    if (!next) {
        const lower = name.toLocaleLowerCase();
        return entry.match.players.some((each) => each.name.toLocaleLowerCase() === lower)
            ? "taken"
            : "full";
    }
    const held = token();
    entry.players.set(held, id);
    update(entry, next);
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
    if (recent.length >= ACTIONS_PER_SECOND) return "limited";
    entry.recent.set(held, [...recent, now]);
    const next = engine.act(entry.match, actor, action, now);
    if (!next) return "refused";
    update(entry, next);
    if (action.type === "kick") {
        for (const [other, playerId] of entry.players) {
            if (playerId !== action.playerId) continue;
            entry.players.delete(other);
            for (const listener of entry.listeners) {
                if (listener.token !== other) continue;
                deliver(listener, { type: "closed" });
                listener.end();
            }
        }
    }
    return "ok";
}

/** The host ends the match for everyone. */
export function closeMatch(code: string, held: string): boolean {
    if (matches.get(code)?.hostToken !== held) return false;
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
    send({ type: "view", view: viewOf(entry, actor) });
    return () => void entry.listeners.delete(listener);
}

/** A question's image, only once that question has been asked. */
export function matchImage(code: string, index: number): string | null {
    const match = matches.get(code)?.match;
    if (!match || match.phase === "lobby" || index > match.index) return null;
    return match.quiz?.questions[index]?.image ?? null;
}

/** For tests: forgets every match. */
export function resetMatches() {
    for (const code of [...matches.keys()]) drop(code);
}
