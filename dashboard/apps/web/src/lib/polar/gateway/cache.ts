/**
 * The gateway's exact-match response cache: an answer a client already got is
 * handed back for the same request instead of buying it again.
 *
 * - Opt-in. Off unless an administrator turned it on (`settings.ts`), and a
 *   request can still say `X-Polar-Cache: off` (never cached, never read) or
 *   `on` (cached even without a temperature, which otherwise reads as the
 *   provider's default of 1 and so as asking for variety).
 * - Exact. The key is the SHA-256 of the request in a canonical form (object
 *   keys sorted, bytes as base64, URLs as text): the owner, the client profile
 *   and its prompt, the model id asked, the messages, the tools and every
 *   sampling option. The owner is part of the key, so one person's answer can
 *   never reach another, and a profile's prompt is, so changing the prompt
 *   stops serving answers written under the old one.
 * - Bounded. Entries and bytes are both capped, the least recently used goes
 *   first, an entry expires after its TTL, and no owner may hold more than a
 *   share of the entries, so one busy client cannot push everybody else out.
 * - Parts, not wire frames. What is kept is the model's answer as AI SDK parts,
 *   so a hit replays through whichever wire asked (OpenAI, Anthropic,
 *   Responses, Gemini, Ollama), streamed or not, exactly as a fresh answer is.
 *
 * In memory, per process: a restart empties it, and two processes keep their
 * own. Pure apart from the module-level instance.
 */

import { createHash } from "node:crypto";
import type { ModelMessage, TextStreamPart, ToolSet } from "ai";
import type { CacheSettings } from "@/lib/polar/gateway/settings";

export type Part = TextStreamPart<ToolSet>;

/** What a request says about caching itself. */
export type CacheHint = "on" | "off" | null;

/** The header a client sets, read case-insensitively. */
export const CACHE_HEADER = "x-polar-cache";

/** The request's own word on caching, or null when it said nothing usable. */
export function cacheHintOf(headers: Headers): CacheHint {
    const value = headers.get(CACHE_HEADER)?.trim().toLowerCase();
    return value === "on" || value === "off" ? value : null;
}

/** The provider default a request with no temperature runs at. */
const DEFAULT_TEMPERATURE = 1;

/** Whether this request may be served from, and stored in, the cache. Pure. */
export function cacheEligible(
    settings: Pick<CacheSettings, "enabled" | "temperatureMax">,
    hint: CacheHint,
    temperature: number | undefined
): boolean {
    if (!settings.enabled || hint === "off") return false;
    const asked = temperature ?? (hint === "on" ? 0 : DEFAULT_TEMPERATURE);
    return asked <= settings.temperatureMax;
}

/** A value with no undefined, functions or class instances left in it,
 *  object keys sorted: two requests that mean the same serialize the same.
 *  Null when it holds something with no stable form (a schema not yet built). */
export function canonical(value: unknown, depth = 0): unknown {
    if (depth > 64) throw new Error("too deep");
    if (value === null || typeof value === "string" || typeof value === "boolean") return value;
    if (typeof value === "number") return Number.isFinite(value) ? value : String(value);
    if (typeof value === "bigint") return value.toString();
    if (value === undefined || typeof value === "function" || typeof value === "symbol") return undefined;
    if (value instanceof URL) return { $url: value.toString() };
    if (value instanceof Date) return { $date: value.toISOString() };
    if (value instanceof Uint8Array) return { $bytes: Buffer.from(value).toString("base64") };
    if (value instanceof ArrayBuffer) return { $bytes: Buffer.from(value).toString("base64") };
    if (Array.isArray(value)) return value.map((entry) => canonical(entry, depth + 1) ?? null);
    if (typeof value === "object") {
        if (typeof (value as { then?: unknown }).then === "function") throw new Error("not settled");
        const out: Record<string, unknown> = {};
        for (const key of Object.keys(value).sort()) {
            const entry = canonical((value as Record<string, unknown>)[key], depth + 1);
            if (entry !== undefined) out[key] = entry;
        }
        return out;
    }
    return undefined;
}

/** The tools as the provider will see them: name, description, schema. */
function toolsOf(tools: ToolSet | undefined): unknown {
    if (!tools) return null;
    return Object.keys(tools)
        .sort()
        .map((name) => {
            const tool = tools[name] as { description?: unknown; inputSchema?: { jsonSchema?: unknown } };
            return { name, description: tool.description ?? null, schema: tool.inputSchema?.jsonSchema ?? null };
        });
}

/** Everything that decides the answer, for the key. */
export interface CacheKeyInput {
    ownerId: string;
    profileId: string | null;
    /** The profile's prompt as it is now; part of the key on its own too. */
    profilePrompt: string;
    model: string;
    messages: readonly ModelMessage[];
    tools?: ToolSet;
    toolChoice?: unknown;
    reasoning?: unknown;
    maxOutputTokens?: number;
    temperature?: number;
    topP?: number;
    topK?: number;
    presencePenalty?: number;
    frequencyPenalty?: number;
    seed?: number;
    stopSequences?: readonly string[];
}

/** The SHA-256 key of a request, or null when it holds something with no
 *  stable form (such a request is simply not cached). Pure. */
export function cacheKey(input: CacheKeyInput): string | null {
    try {
        const text = JSON.stringify(
            canonical({
                v: 1,
                owner: input.ownerId,
                profile: input.profileId,
                prompt: input.profilePrompt,
                model: input.model,
                messages: input.messages,
                tools: toolsOf(input.tools),
                toolChoice: input.toolChoice ?? null,
                reasoning: input.reasoning ?? null,
                maxOutputTokens: input.maxOutputTokens ?? null,
                temperature: input.temperature ?? null,
                topP: input.topP ?? null,
                topK: input.topK ?? null,
                presencePenalty: input.presencePenalty ?? null,
                frequencyPenalty: input.frequencyPenalty ?? null,
                seed: input.seed ?? null,
                stop: input.stopSequences ?? null
            })
        );
        return createHash("sha256").update(text, "utf8").digest("hex");
    } catch {
        return null;
    }
}

/** What an answer is remembered with. */
export interface CachedAnswer {
    parts: Part[];
    /** Who answered and paid, so a hit records the same provider and model. */
    provider: string;
    model: string;
    payer: "own" | "instance";
}

interface Entry {
    owner: string;
    value: CachedAnswer;
    bytes: number;
    expiresAt: number;
}

/** The parts types a wire reads. Everything else (raw chunks, sources,
 *  provider metadata) is left out, which is also what keeps entries small. */
const KEPT = new Set([
    "text-start",
    "text-delta",
    "text-end",
    "reasoning-start",
    "reasoning-delta",
    "reasoning-end",
    "tool-input-start",
    "tool-input-delta",
    "tool-input-end",
    "tool-call",
    "finish"
]);

/** A part as it is stored: only what the wires read. Null for a part not kept. Pure. */
export function storedPart(part: Part): Part | null {
    if (!KEPT.has(part.type)) return null;
    const { providerMetadata: _meta, ...rest } = part as Part & { providerMetadata?: unknown };
    return rest as Part;
}

export interface CacheBounds {
    maxEntries: number;
    maxBytes: number;
    ttlMs: number;
}

/** Most of the entries one owner may hold, as a share of the whole. */
const OWNER_SHARE = 0.25;
/** An answer larger than this share of the byte budget is not kept at all. */
const ENTRY_SHARE = 0.1;

export class ResponseCache {
    private readonly entries = new Map<string, Entry>();
    private readonly owners = new Map<string, number>();
    private bytes = 0;

    constructor(private bounds: CacheBounds) {}

    /** Change the bounds; what no longer fits goes at once. */
    resize(bounds: CacheBounds): void {
        this.bounds = bounds;
        this.evict();
    }

    get size(): number {
        return this.entries.size;
    }

    get usedBytes(): number {
        return this.bytes;
    }

    get(key: string, owner: string, now = Date.now()): CachedAnswer | null {
        const entry = this.entries.get(key);
        if (!entry) return null;
        // Belt and braces: the owner is in the key, and checked again here.
        if (entry.owner !== owner || entry.expiresAt <= now) {
            if (entry.expiresAt <= now) this.remove(key, entry);
            return null;
        }
        // Most recently used goes to the end of the map's order.
        this.entries.delete(key);
        this.entries.set(key, entry);
        return entry.value;
    }

    set(key: string, owner: string, value: CachedAnswer, now = Date.now()): boolean {
        const bytes = Buffer.byteLength(JSON.stringify(value), "utf8") + key.length * 2;
        if (bytes > this.bounds.maxBytes * ENTRY_SHARE) return false;
        const existing = this.entries.get(key);
        if (existing) this.remove(key, existing);
        this.entries.set(key, { owner, value, bytes, expiresAt: now + this.bounds.ttlMs });
        this.bytes += bytes;
        this.owners.set(owner, (this.owners.get(owner) ?? 0) + 1);
        this.evictOwner(owner);
        this.evict(now);
        return true;
    }

    clear(): void {
        this.entries.clear();
        this.owners.clear();
        this.bytes = 0;
    }

    private remove(key: string, entry: Entry): void {
        this.entries.delete(key);
        this.bytes -= entry.bytes;
        const left = (this.owners.get(entry.owner) ?? 1) - 1;
        if (left <= 0) this.owners.delete(entry.owner);
        else this.owners.set(entry.owner, left);
    }

    /** The owner's own oldest entries, past its share. */
    private evictOwner(owner: string): void {
        const most = Math.max(1, Math.floor(this.bounds.maxEntries * OWNER_SHARE));
        if ((this.owners.get(owner) ?? 0) <= most) return;
        for (const [key, entry] of this.entries) {
            if ((this.owners.get(owner) ?? 0) <= most) break;
            if (entry.owner === owner) this.remove(key, entry);
        }
    }

    /** Expired entries, then the least recently used, until both caps hold. */
    private evict(now = Date.now()): void {
        for (const [key, entry] of this.entries) {
            if (this.entries.size <= this.bounds.maxEntries && this.bytes <= this.bounds.maxBytes) {
                if (entry.expiresAt > now) break;
            }
            this.remove(key, entry);
        }
    }
}

/** The bounds the settings name. Pure. */
export function boundsOf(settings: CacheSettings): CacheBounds {
    return {
        maxEntries: settings.maxEntries,
        maxBytes: settings.maxMegabytes * 1024 * 1024,
        ttlMs: settings.ttlSeconds * 1000
    };
}

let shared: ResponseCache | null = null;
let sharedBounds = "";

/** The process's cache, sized to the settings. */
export function responseCache(settings: CacheSettings): ResponseCache {
    const bounds = boundsOf(settings);
    const signature = JSON.stringify(bounds);
    if (!shared) shared = new ResponseCache(bounds);
    else if (signature !== sharedBounds) shared.resize(bounds);
    sharedBounds = signature;
    return shared;
}
