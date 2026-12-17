/**
 * What a run of range requests for one file has in common, kept for a moment so
 * the second request does not pay for the first one's answers again.
 *
 * Both are consulted only AFTER the request has been authorized. Nothing here
 * answers "may this person read it": a person whose access was withdrawn is
 * refused by the route on their next request, whatever is remembered here.
 *
 * Two things are kept, each bounded in count and in age:
 *
 * - The file's `stat`. A seek asks for the size and the modification time to
 *   write `Content-Range` and the validators, and on a NAS that is a round trip
 *   to the share before the first byte. A seek lands seconds after the request
 *   that opened the file, so the answer is reused for a few seconds - never for
 *   a request without a `Range`, nor for one with an `If-Range`, which is the
 *   question of whether the file changed. Anything Polaris writes to a storage
 *   forgets them all (`forgetStatsOnWrite`): one file can be reached through
 *   more than one connection, so no single entry is known to be the only one.
 * - That a visitor to a public link already spent a download on this file. A
 *   player opens a file once and then seeks, and each seek is a range request;
 *   counting each one used a capped link up on a single playback. The visitor is
 *   the one the share log already knows (hashed address and browser), and the
 *   mark only excuses a request that carries a `Range`: a plain request is always
 *   counted, so a header cannot be used to get extra downloads. It lasts while
 *   the file is being played and a few minutes after, and never past a ceiling
 *   counted from the download it stands for.
 */

import type { StorageDriver } from "@polaris/storage";

const STAT_TTL_MS = 5_000;
const PLAYBACK_IDLE_MS = 10 * 60 * 1000;
const PLAYBACK_MAX_MS = 6 * 60 * 60 * 1000;
const KEPT = 500;

interface HeldStats {
    readonly entries: Map<string, { readonly at: number; readonly value: unknown }>;
    /** Goes up on every write, so a stat read across one is not kept. */
    writes: number;
}

/** On the process rather than the module: an action that writes a file and the
 *  route that reads it are bundled apart, each with its own copy of this one. */
const STATS = Symbol.for("polaris.drive-held-stats");
const stats: HeldStats = ((globalThis as Record<symbol, unknown>)[STATS] ??= {
    entries: new Map(),
    writes: 0
} satisfies HeldStats) as HeldStats;

const playbacks = new Map<string, { readonly since: number; readonly at: number }>();

function bound<T>(map: Map<string, T>): void {
    while (map.size > KEPT) map.delete(map.keys().next().value as string);
}

/** The file's stat: the one from a moment ago for a seek, otherwise a fresh
 *  one. */
export async function recentStat<T>(
    key: string,
    headers: Headers,
    read: () => Promise<T>
): Promise<T> {
    const held = stats.entries.get(key);
    const seek = headers.has("range") && !headers.has("if-range");
    if (seek && held && Date.now() - held.at < STAT_TTL_MS) return held.value as T;
    const before = stats.writes;
    const value = await read();
    stats.entries.delete(key);
    if (stats.writes === before) stats.entries.set(key, { at: Date.now(), value });
    bound(stats.entries);
    return value;
}

function forgetStats(): void {
    stats.writes += 1;
    stats.entries.clear();
}

/** The same driver, forgetting every held stat when something is written, moved
 *  or deleted through it - before, and again once it is done. */
export function forgetStatsOnWrite<
    T extends Pick<StorageDriver, "writeStream" | "move" | "delete">
>(driver: T): T {
    const forgetting =
        <A extends unknown[], R>(change: (...args: A) => Promise<R>) =>
        async (...args: A): Promise<R> => {
            forgetStats();
            try {
                return await change(...args);
            } finally {
                forgetStats();
            }
        };
    const { writeStream, move, delete: remove } = driver;
    driver.writeStream = forgetting((...args) => writeStream.apply(driver, args));
    driver.move = forgetting((...args) => move.apply(driver, args));
    driver.delete = forgetting((...args) => remove.apply(driver, args));
    return driver;
}

/** Whether this visitor already spent a download on this file lately. */
export function playbackCounted(key: string): boolean {
    const held = playbacks.get(key);
    if (!held) return false;
    const now = Date.now();
    return now - held.at < PLAYBACK_IDLE_MS && now - held.since < PLAYBACK_MAX_MS;
}

/** Note that this visitor spent a download on this file now. */
export function countPlayback(key: string): void {
    const now = Date.now();
    playbacks.delete(key);
    playbacks.set(key, { since: now, at: now });
    bound(playbacks);
}

/** Note that a playback already counted is still going. Nothing for one that
 *  was never counted or has run out. */
export function continuePlayback(key: string): void {
    const held = playbacks.get(key);
    if (!held || !playbackCounted(key)) return;
    playbacks.delete(key);
    playbacks.set(key, { since: held.since, at: Date.now() });
}

/** Forget everything. For tests. */
export function forgetRangeReads(): void {
    forgetStats();
    playbacks.clear();
}
