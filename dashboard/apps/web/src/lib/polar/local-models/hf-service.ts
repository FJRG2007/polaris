/**
 * The network half of the Hugging Face catalog (`hf.ts`): every search and
 * repository read goes through here, server-side, never from the browser.
 *
 * - Answers are kept in memory for a while (`SEARCH_TTL_MS`, `REPO_TTL_MS`),
 *   and a failed read is remembered too (`FAILED_TTL_MS`), so a screen that
 *   polls, or many people typing the same name, ask the Hub once.
 * - One read at a time per key: a second caller waits for the first.
 * - Each person is limited (`PER_PERSON`), and the whole deployment too
 *   (`PER_DEPLOYMENT`), because the Hub limits anonymous callers by address
 *   and every person here shares this server's.
 *
 * The Hub's public API is free and is not billed per request, so it does not
 * go through `whileServing`; should that change, that is where it goes.
 *
 * Server-only.
 */

import { rateLimit } from "@/lib/rate-limit-service";
import { configuredRequest, readCapped } from "@/lib/safe-fetch";
import * as hf from "./hf";
import * as snapshot from "./snapshot";

const SEARCH_TTL_MS = 10 * 60_000;
const REPO_TTL_MS = 30 * 60_000;
const FAILED_TTL_MS = 60_000;
/** The largest answer read: a repository with thousands of files is a few hundred KiB. */
const MAX_BYTES = 4 * 1024 * 1024;
const TIMEOUT_MS = 10_000;
/** Reads one person may cause a minute; a cached answer costs nothing. */
export const PER_PERSON = { limit: 30, windowMs: 60_000 } as const;
/** Reads the whole deployment may send the Hub in five minutes. */
export const PER_DEPLOYMENT = { limit: 300, windowMs: 5 * 60_000 } as const;
const MAX_ENTRIES = 300;

export type HfRefusal = "rate-limited" | "unavailable" | "not-found";

interface Entry<T> {
    at: number;
    ttl: number;
    value: T | HfRefusal;
}

interface Registry {
    entries: Map<string, Entry<unknown>>;
    reading: Map<string, Promise<unknown>>;
    sent: number[];
}

const REGISTRY = Symbol.for("polaris.polar.hf");

function registry(): Registry {
    const holder = globalThis as { [REGISTRY]?: Registry };
    holder[REGISTRY] ??= { entries: new Map(), reading: new Map(), sent: [] };
    return holder[REGISTRY];
}

/** Forget every cached answer. For tests. */
export function resetHfCache(): void {
    const state = registry();
    state.entries.clear();
    state.reading.clear();
    state.sent = [];
}

/** Whether the deployment may send one more read now, counting it if so. */
function deploymentAllows(now: number): boolean {
    const state = registry();
    state.sent = state.sent.filter((at) => now - at < PER_DEPLOYMENT.windowMs);
    if (state.sent.length >= PER_DEPLOYMENT.limit) return false;
    state.sent.push(now);
    return true;
}

function remember(key: string, entry: Entry<unknown>): void {
    const { entries } = registry();
    entries.delete(key);
    entries.set(key, entry);
    // The oldest go first: a Map keeps insertion order, and a hit re-inserts.
    while (entries.size > MAX_ENTRIES) entries.delete(entries.keys().next().value as string);
}

type Request = typeof configuredRequest;

async function readJson(address: string, request: Request): Promise<unknown | HfRefusal> {
    try {
        const response = await request(address, { timeoutMs: TIMEOUT_MS, headers: { accept: "application/json" } }, { allowPrivate: false });
        if (response.status === 404 || response.status === 401 || response.status === 403) return "not-found";
        if (response.status === 429) return "rate-limited";
        if (!response.ok) return "unavailable";
        const bytes = await readCapped(response as unknown as Parameters<typeof readCapped>[0], MAX_BYTES);
        if (!bytes) return "unavailable";
        return JSON.parse(new TextDecoder().decode(bytes)) as unknown;
    } catch {
        return "unavailable";
    }
}

const isRefusal = (value: unknown): value is HfRefusal => value === "rate-limited" || value === "unavailable" || value === "not-found";

/**
 * One cached read: the held answer while fresh, else one read shared by every
 * caller asking at the same moment. `userId` is charged only for a read that
 * goes to the Hub.
 */
async function cached<T>(
    key: string,
    ttl: number,
    userId: string,
    address: string,
    parse: (body: unknown) => T | HfRefusal,
    request: Request,
    now: number
): Promise<T | HfRefusal> {
    const state = registry();
    const held = state.entries.get(key) as Entry<T> | undefined;
    if (held && now - held.at < held.ttl) {
        remember(key, held);
        return held.value;
    }
    const pending = state.reading.get(key) as Promise<T | HfRefusal> | undefined;
    if (pending) return pending;
    // Registered before anything is awaited, so callers arriving together share it.
    const read = (async (): Promise<T | HfRefusal> => {
        const person = await rateLimit(`polar-hf:${userId}`, PER_PERSON.limit, PER_PERSON.windowMs);
        if (!person.ok || !deploymentAllows(now)) return "rate-limited";
        const body = await readJson(address, request);
        const value = isRefusal(body) ? body : parse(body);
        // A refusal is remembered briefly, an answer for its full time; a
        // rate limit is not remembered at all, it is the Hub's to lift.
        if (value !== "rate-limited") remember(key, { at: now, ttl: isRefusal(value) ? FAILED_TTL_MS : ttl, value });
        return value;
    })().finally(() => state.reading.delete(key));
    state.reading.set(key, read);
    return read;
}

/** A search of the Hub's GGUF or MLX repositories. */
export async function searchHf(
    userId: string,
    input: { query?: unknown; format?: unknown; sort?: unknown },
    request: Request = configuredRequest,
    now = Date.now()
): Promise<hf.HfSearchHit[] | HfRefusal> {
    const query = hf.normalizeQuery(input);
    const key = `search:${query.format}:${query.sort}:${query.query.toLowerCase()}`;
    return cached(key, SEARCH_TTL_MS, userId, hf.searchUrl(query), (body) => hf.readSearch(body, query.format), request, now);
}

/** One repository's quantizations, sizes and hashes. */
export async function hfRepo(
    userId: string,
    id: unknown,
    format: unknown,
    request: Request = configuredRequest,
    now = Date.now()
): Promise<hf.HfRepo | HfRefusal> {
    if (!hf.isRepoId(id)) return "not-found";
    const kind: hf.HfFormat = format === "mlx" ? "mlx" : "gguf";
    return cached(`repo:${kind}:${id}`, REPO_TTL_MS, userId, hf.repoUrl(id), (body) => hf.readRepo(body, kind) ?? "not-found", request, now);
}

/** One repository as a safetensors snapshot vLLM and SGLang run, at its newest commit. */
export async function hfSnapshotRepo(
    userId: string,
    id: unknown,
    request: Request = configuredRequest,
    now = Date.now()
): Promise<snapshot.SnapshotRepo | HfRefusal> {
    if (!hf.isRepoId(id)) return "not-found";
    return cached(`snapshot:${id}`, REPO_TTL_MS, userId, hf.repoUrl(id), (body) => snapshot.readSnapshotRepo(body) ?? "not-found", request, now);
}

/**
 * A model and its quantized versions in safetensors: the repository itself,
 * the model it was made from when it is a quantized one, and what the Hub
 * lists as quantized from that model. Each read is one cached read; a
 * version the Hub does not answer for is left out.
 */
export async function hfSnapshotVariants(
    userId: string,
    id: unknown,
    request: Request = configuredRequest,
    now = Date.now()
): Promise<{ base: string; variants: snapshot.SnapshotRepo[] } | HfRefusal> {
    if (!hf.isRepoId(id)) return "not-found";
    const raw = await cached(`snapshot-card:${id}`, REPO_TTL_MS, userId, hf.repoUrl(id), (body) => ({ base: snapshot.baseModelOf(body) }), request, now);
    if (isRefusal(raw)) return raw;
    const base = raw.base ?? id;
    const listed = await cached(
        `snapshot-quantized:${base}`,
        SEARCH_TTL_MS,
        userId,
        snapshot.quantizedSearchUrl(base),
        (body) => (Array.isArray(body) ? body.flatMap((entry) => (hf.isRepoId((entry as { id?: unknown })?.id) ? [(entry as { id: string }).id] : [])).slice(0, 8) : []),
        request,
        now
    );
    const ids = [...new Set([base, id, ...(isRefusal(listed) ? [] : listed)])];
    const repos = await Promise.all(ids.map((one) => hfSnapshotRepo(userId, one, request, now)));
    const variants = repos.filter((repo): repo is snapshot.SnapshotRepo => !isRefusal(repo));
    if (variants.length === 0) return isRefusal(repos[1]) ? repos[1] : "not-found";
    return { base, variants };
}
