/**
 * Keeping the roster - the list the call screen draws a tile for - in step with
 * who the call server says is actually in the room.
 *
 * The roster is read from the server and asked for again on every roster
 * frame, so reads overlap: joining alone fires one before the seat is taken
 * and another once it is. Answered out of order, the older read - a room with
 * nobody else in it yet - lands last and stays, and the people already in the
 * call only appear once something else makes the roster be read again. So an
 * answer older than the one applied is dropped.
 *
 * And the call server can know about somebody the roster does not list yet: a
 * seat swept while its browser kept its connection, or a read answered just
 * before they sat down. Whoever the call server holds and the roster lacks is a
 * reason to read the roster again rather than leave them without a tile.
 *
 * Pure, so the rules can be checked without a call.
 */

import { z } from "zod";
import { isTvIdentity } from "@/lib/tv/show/room";
import type { MeetingView } from "@/lib/chat/meetings";

/** Somebody who just took a seat, as a `roster` frame names them. */
export const joinedSchema = z.object({ id: z.string(), userId: z.string().nullable(), name: z.string() });

/** The roster with whoever just sat down added, until it is read again. */
export function withJoined(meeting: MeetingView | null, joined: z.infer<typeof joinedSchema>): MeetingView | null {
    if (!meeting || meeting.participants.some((person) => person.id === joined.id)) return meeting;
    const person: MeetingView["participants"][number] = {
        ...joined,
        admission: "admitted",
        guest: joined.userId === null,
        joinedAt: new Date().toISOString(),
        serverMuted: false,
        serverDeafened: false
    };
    return { ...meeting, participants: [...meeting.participants, person] };
}

/** Hands out a number per read, and lets answers land only forwards. */
export interface ReadGate {
    /** Start a read and get its ticket. */
    readonly next: () => number;
    /**
     * Whether this answer may be applied, taking it if so: it must have been
     * asked after the one on screen. Not "the newest one asked": joining asks
     * again on every roster frame, and dropping each answer for having a
     * successor in flight left the roster unread until the frames stopped.
     */
    readonly accept: (ticket: number) => boolean;
    /** Refuse everything asked so far - it was about another call. */
    readonly reset: () => void;
}

export function readGate(): ReadGate {
    let latest = 0;
    let applied = 0;
    return {
        next: () => ++latest,
        accept: (ticket) => {
            if (ticket <= applied) return false;
            applied = ticket;
            return true;
        },
        reset: () => {
            applied = latest;
        }
    };
}

/**
 * The call server's participants the roster has no admitted seat for, this
 * browser's own seat left out. Empty when the two agree.
 */
export function missingFromRoster(
    roster: readonly { readonly id: string; readonly admission: string }[],
    inRoom: Iterable<string>,
    self: string | null
): string[] {
    const listed = new Set(
        roster.filter((person) => person.admission === "admitted").map((person) => person.id)
    );
    const missing: string[] = [];
    for (const identity of inRoom) {
        // A room's TV holds no seat, so the roster never lists it.
        if (identity === self || listed.has(identity) || isTvIdentity(identity)) continue;
        missing.push(identity);
    }
    return missing;
}
