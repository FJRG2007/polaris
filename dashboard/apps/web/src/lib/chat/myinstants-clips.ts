/**
 * MyInstants sounds played straight into a call, kept here for a while.
 *
 * A play from the in-call search is fetched by this server once and then read
 * by everybody in the call from here, so a room of twenty is one request to
 * MyInstants, not twenty, and nobody's browser ever asks MyInstants for
 * anything. Kept as long as the pass a play carries is good, under a byte
 * budget so a run of large files cannot hold the process's memory: the oldest
 * go first, and a file larger than the whole budget is served but not kept.
 *
 * Per process, like every other cache of this kind here: another process asks
 * MyInstants once more, which is the whole cost of not sharing.
 *
 * Server-only.
 */

import { coalescer } from "@/lib/coalesce";
import { myInstants, type MyInstantsSound } from "./myinstants-client";

/** As long as a play's pass (`soundboard-ticket`), so a listener on a slow
 *  link still finds the file the play named. */
const KEEP_MS = 10 * 60 * 1000;
/** The most bytes kept at once. */
const BUDGET_BYTES = 32 * 1024 * 1024;

const kept = new Map<string, { readonly at: number; readonly sound: MyInstantsSound }>();
let keptBytes = 0;
const inFlight = coalescer<MyInstantsSound>({ maxKeys: 64 });

function drop(slug: string): void {
    const entry = kept.get(slug);
    if (!entry) return;
    kept.delete(slug);
    keptBytes -= entry.sound.bytes.length;
}

function keep(slug: string, sound: MyInstantsSound, now: number): void {
    if (sound.bytes.length > BUDGET_BYTES) return;
    drop(slug);
    for (const [oldest] of kept) {
        if (keptBytes + sound.bytes.length <= BUDGET_BYTES) break;
        drop(oldest);
    }
    kept.set(slug, { at: now, sound });
    keptBytes += sound.bytes.length;
}

/** One instant's file, from this server's copy when it still has one. Throws
 *  `MyInstantsError` the way the client does. */
export async function myInstantsClip(slug: string, now = Date.now()): Promise<MyInstantsSound> {
    const entry = kept.get(slug);
    if (entry && now - entry.at < KEEP_MS) return entry.sound;
    if (entry) drop(slug);
    const sound = await inFlight.run(slug, () => myInstants().sound({ slug }));
    if (!kept.has(slug)) keep(slug, sound, Date.now());
    return sound;
}

/** Forget every kept file. For tests. */
export function forgetMyInstantsClips(): void {
    kept.clear();
    keptBytes = 0;
    inFlight.forget();
}
