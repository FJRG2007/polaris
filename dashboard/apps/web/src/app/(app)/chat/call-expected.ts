/**
 * The people a call screen draws before the call has said who is in it.
 *
 * Answering a call or joining one already running, this browser knows who is
 * there before the roster does: the ring named the caller, and the line over
 * the conversation listed the room. The roster is only read once the seat is
 * taken, the call stream has opened and a read has come back - seconds on a
 * slow link - and until then the screen held the reader alone, or nobody at all,
 * which reads as "the caller hung up" at the one moment they are waiting to be
 * heard.
 *
 * So those people are drawn at once, as faces saying they are connecting, and
 * handed over to the roster person by person as it lists them. Whoever the
 * roster still does not list once a read made after this browser was seated
 * has landed is not there: the call says so, and the face goes.
 *
 * Pure, so the rules can be checked without a call.
 */

/** Somebody known to be in the call before the roster has said so. */
export interface ExpectedPerson {
    /** Their seat, where the source knew it (a room's line does; a ring does not). */
    readonly id?: string | null;
    /** Their account; null for a guest. */
    readonly userId: string | null;
    readonly name: string;
}

/** What the roster lists, as far as matching is concerned. */
export interface RosterSeat {
    readonly id: string;
    readonly userId: string | null;
}

/** A face drawn for somebody expected, keyed so it never collides with a seat. */
export interface ExpectedTile {
    readonly key: string;
    readonly userId: string | null;
    readonly name: string;
}

/**
 * The expected people still waiting for the roster.
 *
 * Nobody once the roster has answered for this seat (`settled`): from then on
 * the roster is the whole truth, and leaving is a leave it reports. Before
 * that, everybody expected minus the reader, minus whoever the roster already
 * lists (by seat or by account), each once.
 */
export function expectedTiles(
    expected: readonly ExpectedPerson[] | undefined,
    roster: readonly RosterSeat[] | undefined,
    viewerId: string | null,
    settled: boolean
): ExpectedTile[] {
    if (settled || !expected?.length) return [];
    const seats = new Set((roster ?? []).map((seat) => seat.id));
    const accounts = new Set(
        (roster ?? []).map((seat) => seat.userId).filter((id): id is string => id !== null)
    );
    const seen = new Set<string>();
    const tiles: ExpectedTile[] = [];
    for (const person of expected) {
        if (person.userId !== null && person.userId === viewerId) continue;
        if (person.id && seats.has(person.id)) continue;
        if (person.userId !== null && accounts.has(person.userId)) continue;
        const key = person.userId ? `user:${person.userId}` : person.id ? `seat:${person.id}` : null;
        if (!key || seen.has(key)) continue;
        seen.add(key);
        tiles.push({ key: `expected:${key}`, userId: person.userId, name: person.name });
    }
    return tiles;
}

/**
 * Who to expect on joining: the room as the line over the conversation last
 * listed it, and whoever is ringing, who may not be on that line yet.
 */
export function expectedFrom(
    live: { readonly people: readonly ExpectedPerson[] } | null | undefined,
    caller: ExpectedPerson | null
): ExpectedPerson[] {
    const people = (live?.people ?? []).map(({ id, userId, name }) => ({ id, userId, name }));
    return caller ? [caller, ...people] : people;
}

/**
 * The caller of a call answered from its card, kept for the conversation's
 * screen that the answer navigates to and that joins it. In memory and taken
 * once: the answer is one press in this tab, and a reload is a new start.
 */
const rang = new Map<string, ExpectedPerson>();

export function noteAnswered(meetingId: string, caller: ExpectedPerson): void {
    if (caller.userId || caller.name) rang.set(meetingId, caller);
}

export function takeAnswered(meetingId: string): ExpectedPerson | null {
    const caller = rang.get(meetingId) ?? null;
    rang.delete(meetingId);
    return caller;
}
