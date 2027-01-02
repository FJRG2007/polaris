/**
 * How many services a server can start at the same time, from what it says of itself.
 *
 * A service that changes over runs twice for a moment, so what decides is the memory
 * to spare right now, and half the processors: the other half keeps serving whoever
 * is being served. A server that cannot be read starts them one at a time.
 */

/** Past this, starting more at once only makes them fight over the disk. */
export const MOST_AT_ONCE = 8;

/** What one service starting is given room for. */
const PER_START_KB = 512 * 1024;

/** The share of the memory never counted on. */
const KEPT_FREE = 0.1;

export function lanesFor(processors: number, meminfo: string): number {
    const read = (name: string): number =>
        Number(new RegExp(`^${name}:\\s+(\\d+)`, "m").exec(meminfo)?.[1] ?? Number.NaN);
    const spare = read("MemAvailable") - read("MemTotal") * KEPT_FREE;
    const lanes = Math.min(MOST_AT_ONCE, Math.ceil(processors / 2), Math.floor(spare / PER_START_KB));
    return Number.isFinite(lanes) ? Math.max(1, lanes) : 1;
}
