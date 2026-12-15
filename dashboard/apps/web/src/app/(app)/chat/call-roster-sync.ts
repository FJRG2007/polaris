/**
 * Keeping the roster - the list the call screen draws a tile for - in step with
 * who the call server says is actually in the room.
 *
 * The roster is read from the server and asked for again on every roster
 * frame, so reads overlap: joining alone fires one before the seat is taken
 * and another once it is. Answered out of order, the older read - a room with
 * nobody else in it yet - lands last and stays, and the people already in the
 * call only appear once something else makes the roster be read again. So a
 * read older than one already applied is dropped.
 *
 * And the call server can know about somebody the roster does not list yet: a
 * seat swept while its browser kept its connection, or a read answered just
 * before they sat down. Whoever the call server holds and the roster lacks is a
 * reason to read the roster again rather than leave them without a tile.
 *
 * Pure, so the rules can be checked without a call.
 */

/**
 * Hands out a number per read and lets a read land only when it is newer than
 * the last one that landed.
 *
 * Newer than the last one applied, not the last one started: a newer read that
 * never answers - a timeout, a dropped connection - must not throw away the
 * older one that did. Held to "the last one started", a failed read after a
 * good one left the roster empty and the people in the call without a tile
 * until somebody else joined or left.
 */
export interface ReadGate {
    /** Start a read and get its ticket. */
    readonly next: () => number;
    /** Whether a read with this ticket may be applied, marking it applied when
     *  it may. False for a read older than one already applied. */
    readonly land: (ticket: number) => boolean;
}

export function readGate(): ReadGate {
    let started = 0;
    let landed = 0;
    return {
        next: () => ++started,
        land: (ticket) => {
            if (ticket <= landed) return false;
            landed = ticket;
            return true;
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
        if (identity === self || listed.has(identity)) continue;
        missing.push(identity);
    }
    return missing;
}
