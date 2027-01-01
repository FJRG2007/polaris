/**
 * Party games played in a call: one match per call and game, which everybody
 * in the call who plays it sits in without typing a code. The dashboard checks
 * that the reader is admitted to the call and may play there before it asks;
 * this file only keeps the match each call is on and each person's seat in it,
 * so coming back to the call (a reload, a second tab) is the same seat.
 *
 * Kept in memory beside the matches themselves: a call's match ends with them,
 * and the entry here goes the next time anybody asks for it.
 */

import type { PartyKind, Quiz } from "./schema";
import { holdsSeat, joinByCode, matchInfo, openMatch } from "./match-store";

interface CallRoom {
    readonly code: string;
    readonly kind: PartyKind;
    /** Each person's seat token, by account. */
    readonly seats: Map<string, string>;
}

/** How many calls may have a match at once; the oldest makes way past it. */
const MAX_ROOMS = 2000;
/** How many tries a name gets at being told apart from the ones already seated. */
const NAME_TRIES = 9;

const rooms = new Map<string, CallRoom>();

export type CallSeat =
    | { readonly code: string; readonly token: string }
    | { readonly refused: "full" | "busy" };

/** The seat in this call's match of this game for this person, opening the
 *  match for the first one to ask. */
export function callSeat(
    key: string,
    kind: PartyKind,
    person: { readonly id: string; readonly name: string; readonly locale?: string },
    /** The questions a quiz opens with, made only when a match is opened. */
    quiz?: () => Quiz
): CallSeat {
    let room = rooms.get(key);
    // Its match ended, or is another game's under the same key
    if (room && (!matchInfo(room.code) || room.kind !== kind)) {
        rooms.delete(key);
        room = undefined;
    }
    if (!room) {
        const opened = openMatch({
            kind,
            ownerId: person.id,
            quiz: quiz?.() ?? null,
            locale: person.locale,
            guests: false,
            playAs: person.name
        });
        if (!opened) return { refused: "busy" };
        room = { code: opened.code, kind, seats: new Map([[person.id, opened.token]]) };
        remember(key, room);
        return { code: opened.code, token: opened.token };
    }
    const held = room.seats.get(person.id);
    if (held && holdsSeat(room.code, held)) return { code: room.code, token: held };
    for (let attempt = 1; attempt <= NAME_TRIES; attempt += 1) {
        const name = attempt === 1 ? person.name : `${person.name} ${attempt}`;
        const joined = joinByCode(room.code, name, undefined, person.id);
        if (joined === "taken") continue;
        if (joined === "missing") return { refused: "busy" };
        if (joined === "full") return { refused: "full" };
        room.seats.set(person.id, joined.token);
        return { code: room.code, token: joined.token };
    }
    return { refused: "full" };
}

function remember(key: string, room: CallRoom) {
    rooms.set(key, room);
    // Oldest first: a Map keeps the order its keys were added in
    for (const stale of rooms.keys()) {
        if (rooms.size <= MAX_ROOMS) break;
        rooms.delete(stale);
    }
}

/** For tests: forgets every call's match. */
export function resetCallRooms() {
    rooms.clear();
}
