/**
 * OpenRouter for an account that has never paid: whether a key can spend, and
 * the free models it can still be answered by.
 *
 * - GET https://openrouter.ai/api/v1/key, with the key as a Bearer token,
 *   answers `data.is_free_tier` ("Whether the user has paid for credits
 *   before") and `data.limit_remaining` ("Remaining credits for the key, or
 *   null if unlimited") - openrouter.ai/docs/api-reference/limits.
 * - GET https://openrouter.ai/api/v1/models is the public catalogue, no key
 *   needed; `supported_parameters=tools` keeps the models that call tools.
 *   A free model's id ends in `:free`, and its `pricing.prompt` and
 *   `pricing.completion` are the string "0" -
 *   openrouter.ai/docs/api-reference/list-available-models.
 *
 * Without this the router only learns a key has no credit from a 402 on a
 * paid model, a round trip per turn until the memo of it is noted; and the
 * free models it can fall to are only the few the catalogue happens to list.
 * Both answers are kept in memory, a failed lookup briefly, and a lookup that
 * fails never changes the plan. Server-only.
 */

import { z } from "zod";
import { createHash } from "node:crypto";

const KEY_URL = "https://openrouter.ai/api/v1/key";
const MODELS_URL = "https://openrouter.ai/api/v1/models?supported_parameters=tools";
const TIMEOUT_MS = 2_500;
/** A key's standing changes when its owner tops up: asked again after this. */
const KEY_KEPT_MS = 10 * 60_000;
const MODELS_KEPT_MS = 6 * 60 * 60_000;
const FAILED_KEPT_MS = 2 * 60_000;
/** Keys remembered at most. */
const KEYS_MOST = 500;
/** Free models taken from the catalogue at most. */
export const FREE_MODELS_MOST = 40;

const keySchema = z.object({
    data: z.object({
        is_free_tier: z.boolean().optional(),
        limit_remaining: z.number().nullable().optional()
    })
});

const modelSchema = z.object({
    id: z.string().min(1).max(200),
    name: z.string().max(300).optional(),
    created: z.number().optional(),
    context_length: z.number().nullable().optional(),
    pricing: z.object({ prompt: z.string().optional(), completion: z.string().optional() }).partial().optional(),
    supported_parameters: z.array(z.string()).optional()
});
const modelsSchema = z.object({ data: z.array(z.unknown()).max(5_000) });

/** One free model that calls tools, as the catalogue lists it. */
export interface FreeToolModel {
    id: string;
    name: string;
    contextTokens: number;
    reasoning: boolean;
    releaseDate: string | null;
}

/** Whether a key's answer says it cannot pay: an account that never bought
 *  credit, or a key whose own limit is used up. Null when the answer is not
 *  one this reads. Pure. */
export function keyCannotPay(body: unknown): boolean | null {
    const parsed = keySchema.safeParse(body);
    if (!parsed.success) return null;
    const { is_free_tier: freeTier, limit_remaining: remaining } = parsed.data.data;
    if (freeTier === true) return true;
    if (typeof remaining === "number" && remaining <= 0) return true;
    return freeTier === false ? false : null;
}

/** The free models that call tools in a catalogue answer, newest first. An
 *  entry that does not parse is skipped, not fatal. Pure. */
export function freeToolModels(body: unknown): FreeToolModel[] {
    const parsed = modelsSchema.safeParse(body);
    if (!parsed.success) return [];
    const found: FreeToolModel[] = [];
    for (const entry of parsed.data.data) {
        const model = modelSchema.safeParse(entry);
        if (!model.success) continue;
        const { id, pricing, supported_parameters: params } = model.data;
        const priced = pricing?.prompt === "0" && pricing?.completion === "0";
        if (!id.endsWith(":free") && !priced) continue;
        if (params && !params.includes("tools")) continue;
        found.push({
            id,
            name: model.data.name ?? id,
            contextTokens: model.data.context_length ?? 0,
            reasoning: params?.includes("reasoning") ?? false,
            releaseDate: model.data.created ? new Date(model.data.created * 1000).toISOString().slice(0, 10) : null
        });
    }
    return found
        .sort((a, b) => (b.releaseDate ?? "").localeCompare(a.releaseDate ?? ""))
        .slice(0, FREE_MODELS_MOST);
}

/** How the lookups reach OpenRouter; replaced in tests. */
export const openRouterLookup = { fetch: (url: string, init?: RequestInit) => fetch(url, init) };

async function getJson(url: string, secret?: string): Promise<unknown> {
    const response = await openRouterLookup.fetch(url, {
        headers: secret ? { authorization: `Bearer ${secret}` } : {},
        signal: AbortSignal.timeout(TIMEOUT_MS)
    });
    if (!response.ok) throw new Error(`openrouter answered ${response.status}`);
    return response.json();
}

const keys = new Map<string, { until: number; value: boolean | null }>();

/** Whether this OpenRouter key cannot pay, remembered a while; null when
 *  OpenRouter could not say. Never throws. */
export async function openRouterCannotPay(secret: string, now = Date.now()): Promise<boolean | null> {
    if (!secret) return null;
    const id = createHash("sha256").update(secret).digest("hex");
    const kept = keys.get(id);
    if (kept && kept.until > now) return kept.value;
    let value: boolean | null = null;
    try {
        value = keyCannotPay(await getJson(KEY_URL, secret));
    } catch {
        value = null;
    }
    if (keys.size >= KEYS_MOST) keys.clear();
    keys.set(id, { until: now + (value === null ? FAILED_KEPT_MS : KEY_KEPT_MS), value });
    return value;
}

let models: { until: number; value: FreeToolModel[] | null } | null = null;

/** OpenRouter's free models that call tools, remembered a few hours; null
 *  when the catalogue could not be read. Never throws. */
export async function openRouterFreeModels(now = Date.now()): Promise<FreeToolModel[] | null> {
    if (models && models.until > now) return models.value;
    let value: FreeToolModel[] | null = null;
    try {
        value = freeToolModels(await getJson(MODELS_URL));
    } catch {
        value = null;
    }
    models = { until: now + (value === null ? FAILED_KEPT_MS : MODELS_KEPT_MS), value };
    return value;
}

/** Forgets every lookup; for tests. */
export function resetOpenRouterLookups(): void {
    keys.clear();
    models = null;
}
