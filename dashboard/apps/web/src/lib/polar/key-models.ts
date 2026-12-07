/**
 * Every model a provider lists to the key a person connected, for the picker.
 *
 * The public index is a summary: it can lag a provider by weeks and leaves out
 * whatever it judged retired, so a connected key would offer less than the
 * provider serves it. A provider reached through an OpenAI-compatible endpoint
 * is asked `GET {base}/models` with that key instead (`readModelsWithKey`), the
 * way OpenCode and Cursor list a connected provider's models.
 *
 * Kept per person and provider in this process for `KEPT_MS`, a failed read
 * for `FAILED_KEPT_MS`, at most `KEPT_MOST` lists; a new key is a new list.
 * Only the picker reads: a due list is answered from what is kept and
 * refreshed behind it, and one with nothing kept waits, never past the
 * endpoint's own timeout. A chat turn only looks at what is kept, so it never
 * waits on a provider's list or reads a key for one.
 *
 * Server-only.
 */

import { createHash } from "node:crypto";
import { readModelsWithKey } from "@/lib/agents/endpoint-models";

/** One model as the provider listed it. */
export interface KeyListedModel {
    readonly id: string;
    readonly name: string;
}

type Listed = readonly KeyListedModel[] | null;

const KEPT_MS = 10 * 60 * 1000;
const FAILED_KEPT_MS = 60 * 1000;
const KEPT_MOST = 2000;

const kept = new Map<string, { models: Listed; key: string; until: number }>();
/** Lists being read now, so one key is never asked twice at once. */
const reading = new Map<string, Promise<Listed>>();

const slotOf = (userId: string, slug: string) => JSON.stringify([userId, slug]);

/** Which key a list was read with: never the key itself. */
const digestOf = (apiKey: string) => createHash("sha256").update(apiKey).digest("hex").slice(0, 16);

async function refresh(slot: string, digest: string, slug: string, baseUrl: string, apiKey: string): Promise<Listed> {
    const rows = await readModelsWithKey(slug, baseUrl, apiKey).catch(() => null);
    const read = rows !== null && rows.length > 0;
    // A remembered list outlives a failed read: the provider did not stop
    // serving models because it did not answer once.
    const before = kept.get(slot);
    const models: Listed = read
        ? rows.map((row) => ({ id: row.modelId, name: row.name }))
        : before?.key === digest
          ? before.models
          : null;
    kept.delete(slot);
    if (kept.size >= KEPT_MOST) {
        const oldest = kept.keys().next().value;
        if (oldest !== undefined) kept.delete(oldest);
    }
    kept.set(slot, { models, key: digest, until: Date.now() + (read ? KEPT_MS : FAILED_KEPT_MS) });
    return models;
}

/** What was last read for this person and provider, however old; null when
 *  nothing was. What a chat turn goes by. */
export function keptKeyListedModels(userId: string, slug: string): Listed {
    return kept.get(slotOf(userId, slug))?.models ?? null;
}

/**
 * What the provider lists to this key, for the picker: what is kept when it
 * was read with this key (refreshed behind it when due), else a fresh read.
 */
export async function keyListedModels(
    userId: string,
    slug: string,
    endpoint: { baseUrl: string; apiKey: string }
): Promise<Listed> {
    const slot = slotOf(userId, slug);
    const digest = digestOf(endpoint.apiKey);
    const entry = kept.get(slot);
    const same = entry !== undefined && entry.key === digest;
    if (same && entry.until > Date.now()) return entry.models;
    let pending = reading.get(slot);
    if (!pending) {
        pending = refresh(slot, digest, slug, endpoint.baseUrl, endpoint.apiKey).finally(() => reading.delete(slot));
        reading.set(slot, pending);
    }
    return same ? entry.models : pending;
}

/** Forget every kept list (tests). */
export function forgetKeyListedModels(): void {
    kept.clear();
    reading.clear();
}
