/**
 * When a device that an account stopped listing is gone, and when one that was
 * marked gone is simply back.
 *
 * A listing that lacks a device is weak evidence: a power cut takes the access
 * point and the internet with it, a maker's cloud answers with part of the list
 * or refuses, a hub reboots. Marking the device gone on the first such listing
 * made it refuse every press until somebody found the Restore button, so a gone
 * mark needs a long absence, and never one that the whole account shares.
 *
 * Pure, so each case is a test and not a day of waiting.
 */

/** How long a device has to go unseen before a listing without it means it left. */
export const GONE_AFTER_MS = 3 * 24 * 60 * 60 * 1000;

/** How long a whole account may be silent before its devices count as removed
 *  rather than as an outage: a house shut for a fortnight is not a house that
 *  sold everything. */
export const OUTAGE_LIMIT_MS = 14 * 24 * 60 * 60 * 1000;

/** How long after being marked gone a device that answers again comes back on
 *  its own. Past it, it may have spent the time with somebody else, and its
 *  owner is asked. */
export const RETURNS_ALONE_MS = 7 * 24 * 60 * 60 * 1000;

export interface Sighting {
    readonly id: string;
    readonly externalId: string;
    /** When it was last read; null when it never was. */
    readonly stateAt: Date | null;
}

const unseenFor = (row: Sighting, now: number): number =>
    row.stateAt ? now - row.stateAt.getTime() : Number.POSITIVE_INFINITY;

/**
 * The devices of one account that have left, given a listing that is complete
 * (a refused or partial one is never asked about) and what the account held.
 * Each must have gone unseen for `GONE_AFTER_MS`; and when most of the account
 * is missing at once it is an outage of the account, not the removal of its
 * devices, until the silence outlasts `OUTAGE_LIMIT_MS`.
 */
export function goneIds(
    held: readonly Sighting[],
    listed: ReadonlySet<string>,
    now: number = Date.now()
): string[] {
    const missing = held.filter((row) => !listed.has(row.externalId));
    const eligible = missing.filter((row) => unseenFor(row, now) >= GONE_AFTER_MS);
    if (eligible.length === 0) return [];
    const siteWide = held.length >= 2 && missing.length * 2 > held.length;
    const left = siteWide
        ? eligible.filter((row) => unseenFor(row, now) >= OUTAGE_LIMIT_MS)
        : eligible;
    return left.map((row) => row.id);
}

/** Whether a device marked gone at `goneAt` and seen again returns by itself. */
export function returnsAlone(goneAt: Date, now: number = Date.now()): boolean {
    return now - goneAt.getTime() < RETURNS_ALONE_MS;
}
