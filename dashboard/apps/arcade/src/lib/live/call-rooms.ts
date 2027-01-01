/**
 * Live games played in a call: one room per call and game, which everybody in
 * the call who plays it sits in without typing a code. The dashboard checks
 * that the reader is admitted to the call and may play there before it asks;
 * this file only keeps the room each call is on. A room nobody watches closes
 * itself (`rooms`), and the next one to ask opens another.
 */

import type { LiveKind } from "./types";
import { parseLiveOptions } from "./options";
import { createRoom, joinRoom, liveRoom } from "./rooms";
import type { CallSeat } from "../party/call-matches";

/** How many calls are remembered; the oldest makes way past it. */
const MAX_CALLS = 200;

const calls = new Map<string, string>();

/** The rules a call's room opens with: played together, so the maze is shared. */
const CALL_RULES: Record<LiveKind, Record<string, string>> = {
    tidepool: {},
    fireflies: { mode: "coop" },
    snake: {}
};

/** This person's seat in the call's room of this game, opening the room for the
 *  first one to ask. Coming back is the same seat. */
export function callLiveSeat(
    key: string,
    kind: LiveKind,
    person: { readonly id: string; readonly name: string }
): CallSeat {
    let code = calls.get(key);
    if (code && liveRoom(code)?.kind !== kind) code = undefined;
    if (!code) {
        const rules = parseLiveOptions(kind, CALL_RULES[kind]);
        const made = rules ? createRoom({ kind, ownerId: person.id, rules }) : "full";
        if (typeof made === "string") return { refused: "busy" };
        code = made.code;
        calls.delete(key);
        calls.set(key, code);
        // Oldest first: a Map keeps the order its keys were added in
        for (const stale of calls.keys()) {
            if (calls.size <= MAX_CALLS) break;
            calls.delete(stale);
        }
    }
    const joined = joinRoom(code, person.id, person.name);
    if (typeof joined === "string") return { refused: joined === "full" ? "full" : "busy" };
    return { code, token: joined.token };
}
