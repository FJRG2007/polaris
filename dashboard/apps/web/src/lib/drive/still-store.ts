/**
 * Video frames kept on the device, so a reload or a new tab does not draw a
 * whole folder again.
 *
 * Cache Storage, which Polaris already uses for the media a chat fetched ahead
 * (`chat/media-download`). The memory layer in `video-still` stays the first
 * one - a tile paints from it in its first render - and this is what refills it
 * after the page was gone.
 *
 * Kept per account: the key starts with the account the page was drawn for, so
 * one account never reads another's frames even if clearing was missed, and
 * `dropStoredStills` (signing out, switching account) removes the lot. Bounded in
 * count with the oldest dropped first, in the size of one entry, and in age.
 *
 * Every call is allowed to fail and says so by doing nothing: a browser without
 * Cache Storage, a private window, a full disk. The caller falls back to the
 * memory layer without being told.
 */

import { currentAccount } from "@/lib/account-marker";

export const STILL_CACHE = "polaris-drive-stills";

/** Frames kept. A frame is webp or jpeg at tile size, a few kilobytes, so
 *  this is single-digit megabytes. */
const MAX_ENTRIES = 500;

/** The largest single frame worth keeping. */
const MAX_BYTES = 64 * 1024;

/** How long a stored frame is trusted. Withdrawn access shows through as a frame
 *  for at most this long, and only on a device the account was used on. */
const MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;

/** Writes between sweeps of the oldest entries, the first of a page included: a
 *  visit that keeps only a few frames must not be one that never sweeps. */
const SWEEP_EVERY = 20;

let writes = 0;

async function open(): Promise<Cache | null> {
    try {
        return typeof caches === "undefined" ? null : await caches.open(STILL_CACHE);
    } catch {
        return null;
    }
}

/** The request a frame is stored under, or null when no account is known to
 *  keep it for. */
export function storedStillRequest(id: string): Request | null {
    const account = currentAccount();
    if (!account) return null;
    try {
        return new Request(
            `${globalThis.location.origin}/__polaris/drive-still/${encodeURIComponent(account)}/${encodeURIComponent(id)}`
        );
    } catch {
        return null;
    }
}

/** A frame stored earlier for this account, or null. */
export async function readStoredStill(id: string): Promise<string | null> {
    const request = storedStillRequest(id);
    if (!request) return null;
    try {
        const cache = await open();
        if (!cache) return null;
        const found = await cache.match(request);
        if (!found) return null;
        const at = Number(found.headers.get("x-stored-at"));
        if (!Number.isFinite(at) || Date.now() - at > MAX_AGE_MS) {
            await cache.delete(request);
            return null;
        }
        const still = await found.text();
        return still.startsWith("data:image/") ? still : null;
    } catch {
        return null;
    }
}

/** Whether a frame is small enough to keep. */
export function storableStill(still: string): boolean {
    return still.length <= MAX_BYTES;
}

/** Keep a frame. Fire and forget; a failure keeps nothing. */
export async function writeStoredStill(id: string, still: string): Promise<void> {
    const request = storedStillRequest(id);
    if (!request || !storableStill(still)) return;
    try {
        const cache = await open();
        if (!cache) return;
        await cache.put(
            request,
            new Response(still, { headers: { "x-stored-at": String(Date.now()) } })
        );
        writes += 1;
        if (writes % SWEEP_EVERY === 1) await sweep(cache);
    } catch {
        // Nothing kept; the memory layer still has it.
    }
}

/** Drop what is over the count, oldest first, and what has outlived its age. */
async function sweep(cache: Cache): Promise<void> {
    const keys = await cache.keys();
    const over = Math.max(0, keys.length - MAX_ENTRIES);
    for (const request of keys.slice(0, over)) await cache.delete(request);
    for (const request of keys.slice(over)) {
        const found = await cache.match(request);
        const at = Number(found?.headers.get("x-stored-at"));
        if (Number.isFinite(at) && Date.now() - at <= MAX_AGE_MS) break;
        await cache.delete(request);
    }
}

/** Forget every stored frame. What signing out and switching account do. */
export async function dropStoredStills(): Promise<void> {
    try {
        await globalThis.caches?.delete(STILL_CACHE);
    } catch {
        // Nothing to forget.
    }
}
