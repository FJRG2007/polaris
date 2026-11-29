/**
 * The catalogue of models Polaris offers to install on a computer, read from
 * the repository's main branch so a model is added without a release, with the
 * copy in this build as the answer whenever that read fails or is still in
 * flight. Validated with `core.readModelCatalogue`, capped at
 * `core.LOCAL_MODEL_CATALOGUE_BYTES`, kept in memory and refreshed in the
 * background: a screen never waits on GitHub.
 *
 * Server-only.
 */

import * as core from "@polaris/core";
import { configuredRequest, readCapped } from "@/lib/safe-fetch";

/** How long a fetched catalogue is used before it is read again. */
const FRESH_MS = 60 * 60_000;
/** How long a failed read waits before the next try. */
const RETRY_MS = 5 * 60_000;

let held: { catalogue: core.ModelCatalogue; at: number } | null = null;
let failedAt = 0;
let reading: Promise<void> | null = null;

/** One read of the published catalogue, or null when it is not one. */
export async function fetchModelCatalogue(request: typeof configuredRequest = configuredRequest): Promise<core.ModelCatalogue | null> {
    try {
        const response = await request(core.LOCAL_MODEL_CATALOGUE_URL, { timeoutMs: 8000 }, { allowPrivate: false });
        if (!response.ok) return null;
        const bytes = await readCapped(response as unknown as Parameters<typeof readCapped>[0], core.LOCAL_MODEL_CATALOGUE_BYTES);
        if (!bytes) return null;
        return core.readModelCatalogue(JSON.parse(new TextDecoder().decode(bytes)));
    } catch {
        return null;
    }
}

/** The newer of the two, by its `updated` day, so a stale main never hides a model this build already knows. Pure. */
export function newerCatalogue(fetched: core.ModelCatalogue | null, bundled: core.ModelCatalogue): core.ModelCatalogue {
    return fetched && fetched.updated >= bundled.updated ? fetched : bundled;
}

/** The catalogue to show now: the last good read, else the bundled copy. A
 *  read older than an hour is refreshed behind the answer. */
export function modelCatalogue(now = Date.now()): core.ModelCatalogue {
    const stale = !held || now - held.at > FRESH_MS;
    if (stale && !reading && now - failedAt > RETRY_MS) {
        reading = fetchModelCatalogue()
            .then((fetched) => {
                if (fetched) held = { catalogue: fetched, at: Date.now() };
                else failedAt = Date.now();
            })
            .finally(() => {
                reading = null;
            });
    }
    return newerCatalogue(held?.catalogue ?? null, core.BUNDLED_MODEL_CATALOGUE);
}
