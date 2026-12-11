/**
 * Keeping the roster - the list the call screen draws a tile for - in step with
 * who the call server says is actually in the room.
 *
 * The roster is read from the server and asked for again on every roster
 * frame, so reads overlap: joining alone fires one before the seat is taken
 * and another once it is. Answered out of order, the older read - a room with
 * nobody else in it yet - lands last and stays, and the people already in the
 * call only appear once something else makes the roster be read again. So only
 * the newest read is ever applied.
 *
 * And the call server can know about somebody the roster does not list yet: a
 * seat swept while its browser kept its connection, or a read answered just
 * before they sat down. Whoever the call server holds and the roster lacks is a
 * reason to read the roster again rather than leave them without a tile.
 *
 * Pure, so the rules can be checked without a call.
 */

/** Hands out a number per read; only the last one handed out may be applied. */
export interface ReadGate {
    /** Start a read and get its ticket. */
    readonly next: () => number;
    /** Whether a read with this ticket is still the newest one started. */
    readonly current: (ticket: number) => boolean;
}

export function readGate(): ReadGate {
    let latest = 0;
    return {
        next: () => ++latest,
        current: (ticket) => ticket === latest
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
