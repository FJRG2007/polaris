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
 *   a request without a `Range`, which always asks.
 * - That a visitor to a public link already spent a download on this file. A
 *   player opens a file once and then seeks, and each seek is a range request;
 *   counting each one used a capped link up on a single playback. The visitor is
 *   the one the share log already knows (hashed address and browser), and the
 *   mark only excuses a request that carries a `Range`: a plain request is always
 *   counted, so a header cannot be used to get extra downloads, and the mark
 *   expires without being renewed.
 */

const STAT_TTL_MS = 5_000;
const PLAYBACK_TTL_MS = 10 * 60 * 1000;
const KEPT = 500;

const stats = new Map<string, { readonly at: number; readonly value: unknown }>();
const playbacks = new Map<string, number>();

function bound<T>(map: Map<string, T>): void {
    while (map.size > KEPT) map.delete(map.keys().next().value as string);
}

/** The file's stat: the one from a moment ago for a ranged request, otherwise a
 *  fresh one. */
export async function recentStat<T>(
    key: string,
    ranged: boolean,
    read: () => Promise<T>
): Promise<T> {
    const held = stats.get(key);
    if (ranged && held && Date.now() - held.at < STAT_TTL_MS) return held.value as T;
    const value = await read();
    stats.delete(key);
    stats.set(key, { at: Date.now(), value });
    bound(stats);
    return value;
}

/** Whether this visitor already spent a download on this file lately. */
export function playbackCounted(key: string): boolean {
    const at = playbacks.get(key);
    return at !== undefined && Date.now() - at < PLAYBACK_TTL_MS;
}

/** Note that this visitor spent a download on this file now. */
export function countPlayback(key: string): void {
    playbacks.delete(key);
    playbacks.set(key, Date.now());
    bound(playbacks);
}

/** Forget everything. For tests. */
export function forgetRangeReads(): void {
    stats.clear();
    playbacks.clear();
}
