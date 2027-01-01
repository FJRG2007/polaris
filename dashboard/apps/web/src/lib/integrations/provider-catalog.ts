/**
 * The AI provider catalog, stored.
 *
 * A marketplace of thousands cannot be a TypeScript array: every provider added
 * would be a release, and every screen that drew the list would ship all of it.
 * So the catalog is rows (`ModelProviderEntry`), filled from three places:
 *
 *   - builtin and seed rows, written from code on every boot (the hand-written
 *     registry entries and the table in `model-providers.ts`). Idempotent: a
 *     row already matching its code is not written again.
 *   - index rows, from the public model index (models.dev) on the catalog's
 *     daily refresh. Validated, bounded in size, sent with the last ETag, and a
 *     failed or empty download keeps the rows already stored.
 *   - custom rows, an OpenAI- or Anthropic-compatible endpoint an operator adds
 *     from the AI providers screen.
 *
 * The synchronous readers (which provider a model needs, the variable a run
 * reads, the endpoint a key is checked at) read the copy this module keeps in
 * `provider-catalog-snapshot.ts`; screens page through `searchProviderCatalog`,
 * so no browser is ever handed the whole list.
 */

import { z } from "zod";
import { prisma, type Prisma } from "@polaris/db";
import { forgetEndpointModels, refreshEndpointModels } from "@/lib/agents/endpoint-models";
import { MODEL_INTEGRATIONS } from "@/lib/integrations/registry";
import { customKeyless, setCustomKeyless } from "@/lib/polar/keyless";
import { PROVIDER_ALIASES } from "@/lib/integrations/provider-aliases";
import { PROVIDER_ENDPOINTS } from "@/lib/polar/provider-endpoints";
import { SPEECH_PROVIDER_SEEDS } from "@/lib/integrations/speech-providers";
import {
    refreshProviderFeed,
    restoreProviderFeed,
    type FeedRefresh
} from "@/lib/integrations/provider-feed";
import type { ModelProviderSeed, ProviderKind } from "@/lib/integrations/model-providers";
import {
    LIFECYCLE_REASONS,
    type LifecycleReason,
    type ProviderLifecycle
} from "@/lib/integrations/provider-record";
import {
    catalogProviders,
    replaceCatalogProviders,
    seedCatalogProviders,
    type CatalogProvider,
    type CatalogSource
} from "@/lib/integrations/provider-catalog-snapshot";
import {
    customProviderSchema,
    slugifyProviderName,
    type CustomProviderRefusal
} from "@/lib/integrations/custom-provider-schema";

/** The hand-written providers' variables (`agent-providers.ts`), which nothing
 *  from the index or an operator may claim. Written here rather than imported,
 *  since that module reads this one's snapshot. */
const BUILTIN_ENV: Readonly<Record<string, string>> = {
    anthropic: "ANTHROPIC_API_KEY",
    openai: "OPENAI_API_KEY",
    "google-ai": "GEMINI_API_KEY",
    xai: "XAI_API_KEY",
    deepseek: "DEEPSEEK_API_KEY",
    moonshot: "MOONSHOT_API_KEY",
    groq: "GROQ_API_KEY",
    cerebras: "CEREBRAS_API_KEY",
    openrouter: "OPENROUTER_API_KEY"
};

/** Index ids that are deliberately not offered: clouds that need more than one
 *  credential (an access key and a secret, a project and a region), and agent
 *  subscriptions whose token is not an API key. The multi-credential ones are
 *  also caught by having more than one variable; named so the rule is visible. */
export const INDEX_EXCLUDED: ReadonlySet<string> = new Set([
    "amazon-bedrock",
    "azure",
    "azure-cognitive-services",
    "google-vertex",
    "google-vertex-anthropic",
    "github-copilot",
    "github-models",
    "gitlab",
    "cloudflare-workers-ai",
    "cloudflare-ai-gateway",
    "sap-ai-core"
]);

/** The index's ids the hand-written providers are filed under there. */
const BUILTIN_INDEX_IDS: ReadonlySet<string> = new Set([
    ...Object.keys(BUILTIN_ENV),
    "google",
    "moonshotai"
]);

/** Largest index download read. The whole index is a few megabytes; anything
 *  far past that is not the index. */
export const INDEX_MAX_BYTES = 32 * 1024 * 1024;

/** Most providers taken from one download, so a hostile or broken index cannot
 *  fill the table without bound. */
export const INDEX_MAX_PROVIDERS = 5000;

const INDEX_URL = "https://models.dev/api.json";
const INDEX_TIMEOUT_MS = 20_000;
const STATE_ID = "index";

/** How long the snapshot is trusted before a request reads the store again. */
const SNAPSHOT_TTL_MS = 60_000;

// ---------------------------------------------------------------------------
// Rows
// ---------------------------------------------------------------------------

const SELECT = {
    slug: true,
    name: true,
    kind: true,
    source: true,
    envVar: true,
    summary: true,
    docsUrl: true,
    keyUrl: true,
    probe: true,
    baseUrl: true,
    wire: true,
    anthropicBaseUrl: true,
    outsideIndex: true,
    defaultModelSlug: true,
    defaultModelLabel: true,
    freeKind: true,
    freeNote: true,
    logo: true,
    status: true,
    statusSince: true,
    statusReason: true,
    replacedBy: true
} as const;

type Row = {
    slug: string;
    name: string;
    kind: string;
    source: string;
    envVar: string;
    summary: string;
    docsUrl: string;
    keyUrl: string | null;
    probe: string | null;
    baseUrl: string | null;
    wire: string | null;
    anthropicBaseUrl: string | null;
    outsideIndex: boolean;
    defaultModelSlug: string;
    defaultModelLabel: string;
    freeKind: string | null;
    freeNote: string | null;
    logo: string | null;
    /** active | deprecated | removed */
    status: string;
    statusSince: string | null;
    statusReason: string | null;
    replacedBy: string | null;
};

const KINDS: readonly ProviderKind[] = ["lab", "host", "gateway", "listed"];

/** A stored row as the readers take it. Null for a builtin row, which the
 *  readers carry in code. */
export function rowToProvider(row: Row): CatalogProvider | null {
    if (row.source === "builtin") return null;
    const source: CatalogSource =
        row.source === "index" || row.source === "custom" ? row.source : "seed";
    const kind = (KINDS as readonly string[]).includes(row.kind)
        ? (row.kind as ProviderKind)
        : "listed";
    return {
        slug: row.slug,
        name: row.name,
        kind,
        source,
        envVar: row.envVar,
        summary: row.summary,
        docsUrl: row.docsUrl,
        keyUrl: row.keyUrl ?? undefined,
        probe: row.probe ?? undefined,
        baseUrl: row.baseUrl ?? undefined,
        wire: row.wire === "anthropic" ? "anthropic" : row.wire === "openai" ? "openai" : undefined,
        anthropicBaseUrl: row.anthropicBaseUrl ?? undefined,
        outsideIndex: row.outsideIndex || undefined,
        defaultModel: { label: row.defaultModelLabel, slug: row.defaultModelSlug },
        free:
            row.freeKind === "free" || row.freeKind === "trial"
                ? { kind: row.freeKind, note: row.freeNote ?? "" }
                : undefined,
        logo: row.logo ?? undefined,
        status: lifecycleOf(row)
    };
}

/** A stored row's lifecycle, or undefined for an active one. Pure. */
export function lifecycleOf(row: {
    status: string;
    statusSince: string | null;
    statusReason: string | null;
    replacedBy: string | null;
}): ProviderLifecycle | undefined {
    if (row.status !== "deprecated" && row.status !== "removed") return undefined;
    const reason = (LIFECYCLE_REASONS as readonly string[]).includes(row.statusReason ?? "")
        ? (row.statusReason as LifecycleReason)
        : "unsupported";
    return {
        state: row.status,
        since: row.statusSince ?? "",
        reason,
        ...(row.replacedBy ? { replacement: row.replacedBy } : {})
    };
}

/** The prefixes a provider's own hosts carry in front of its name. */
const HOST_PREFIX = /^(?:www|docs|api|app|platform|console|cloud|dashboard)\./;

/** A word with its punctuation gone, so "venice.ai" meets "Venice AI". Pure. */
function compactWord(text: string): string {
    return text.replace(/[^\p{L}\p{N}]/gu, "");
}

/** A provider's site as people type it ("venice.ai"), from its links. Pure. */
function siteOf(url: string | null | undefined): string | null {
    if (!url) return null;
    try {
        return new URL(url).hostname.toLowerCase().replace(HOST_PREFIX, "");
    } catch {
        return null;
    }
}

/** A typed search word cleaned of the address around it ("https://www.venice.ai/" -> "venice.ai"). Pure. */
export function searchWord(word: string): string {
    return word
        .toLowerCase()
        .replace(/^https?:\/\//, "")
        .replace(/^www\./, "")
        .replace(/\/+$/, "");
}

/** The forms a typed word matches by: as typed, and without its punctuation. Pure. */
export function searchForms(word: string): string[] {
    const typed = searchWord(word);
    const compact = compactWord(typed);
    return compact && compact !== typed ? [typed, compact] : [typed];
}

/**
 * What the search matches: the name, the slug, the words people use and the
 * provider's site, each also without its punctuation, so "venice.ai",
 * "veniceai" and "open-router" find Venice AI and OpenRouter.
 */
export function searchTextOf(
    slug: string,
    name: string,
    urls: Array<string | null | undefined> = []
): string {
    const sites = [...new Set(urls.map(siteOf).filter((site): site is string => Boolean(site)))];
    const parts = [name, slug, ...(PROVIDER_ALIASES[slug] ?? []), ...sites].map((part) =>
        part.toLowerCase()
    );
    const compact = parts.map(compactWord).filter((part, index) => part && part !== parts[index]);
    return [...parts, ...compact].join(" ");
}

/** A provider as the row written for it. */
export function providerToRow(
    seed: ModelProviderSeed,
    source: CatalogSource | "builtin",
    rank: number
): Row & { rank: number; searchText: string } {
    return {
        slug: seed.slug,
        name: seed.name,
        kind: seed.kind,
        source,
        rank,
        envVar: seed.envVar,
        summary: seed.summary,
        docsUrl: seed.docsUrl,
        keyUrl: seed.keyUrl ?? null,
        probe: seed.probe ?? null,
        baseUrl: seed.baseUrl ?? null,
        wire: seed.wire ?? null,
        anthropicBaseUrl: seed.anthropicBaseUrl ?? null,
        outsideIndex: seed.outsideIndex === true,
        defaultModelSlug: seed.defaultModel.slug,
        defaultModelLabel: seed.defaultModel.label,
        freeKind: seed.free?.kind ?? null,
        freeNote: seed.free?.note ?? null,
        logo: seed.logo ?? null,
        status: seed.status?.state ?? "active",
        statusSince: seed.status?.since ?? null,
        statusReason: seed.status?.reason ?? null,
        replacedBy: seed.status?.replacement ?? null,
        searchText: searchTextOf(seed.slug, seed.name, [seed.docsUrl, seed.keyUrl, seed.baseUrl])
    };
}

/** The hand-written registry entries, as rows, so the search lists them first. */
function builtinRows(): Array<Row & { rank: number; searchText: string }> {
    const seeded = new Set(seedCatalogProviders().map((seed) => seed.slug));
    return MODEL_INTEGRATIONS.filter((entry) => !seeded.has(entry.slug)).map((entry, index) =>
        providerToRow(
            {
                slug: entry.slug,
                name: entry.name,
                kind: "lab",
                envVar: BUILTIN_ENV[entry.slug] ?? "",
                summary: entry.summary,
                docsUrl: entry.docsUrl ?? "",
                keyUrl: entry.setupLinks?.[0]?.url,
                defaultModel: entry.defaultModel ?? { label: "", slug: "" },
                free: entry.freeTier
            },
            "builtin",
            index
        )
    );
}

function sameRow(a: Record<string, unknown>, b: Record<string, unknown>): boolean {
    return Object.keys(b).every((key) => (a[key] ?? null) === (b[key] ?? null));
}

// ---------------------------------------------------------------------------
// Seeding and the snapshot
// ---------------------------------------------------------------------------

/**
 * Write the code's providers into the store. Idempotent: a row already equal to
 * its code is left alone, so a boot after the first writes nothing. A custom or
 * index row that took a seeded slug before the seed existed is overwritten,
 * since the seed is the curated description of that provider.
 */
export async function seedProviderCatalog(): Promise<{ written: number }> {
    const wanted = [
        ...builtinRows(),
        ...seedCatalogProviders().map((seed) => providerToRow(seed, "seed", 50))
    ];
    const existing = await prisma.modelProviderEntry.findMany({
        where: { slug: { in: wanted.map((row) => row.slug) } },
        select: { ...SELECT, rank: true, searchText: true }
    });
    const bySlug = new Map(existing.map((row) => [row.slug, row]));
    const changed = wanted.filter((row) => {
        const stored = bySlug.get(row.slug);
        return !stored || !sameRow(stored, row);
    });
    for (let i = 0; i < changed.length; i += 100) {
        await prisma.$transaction(
            changed.slice(i, i + 100).map((row) =>
                prisma.modelProviderEntry.upsert({
                    where: { slug: row.slug },
                    create: row,
                    update: row
                })
            )
        );
    }
    return { written: changed.length };
}

/** Read every provider the readers need into the snapshot. */
export async function loadProviderCatalog(): Promise<number> {
    const rows = await prisma.modelProviderEntry.findMany({
        where: { source: { not: "builtin" } },
        select: SELECT,
        orderBy: [{ rank: "asc" }, { name: "asc" }],
        take: INDEX_MAX_PROVIDERS + 2000
    });
    const providers = rows.map(rowToProvider).filter((row): row is CatalogProvider => row !== null);
    replaceCatalogProviders(providers);
    return providers.length;
}

let loadedAt = 0;
let seeded = false;
let inFlight: Promise<void> | null = null;

/**
 * Make the snapshot current: seeds the store once per process, then reads it at
 * most once a minute. Never throws - a store that cannot be read leaves the
 * snapshot as it was (the seed table at worst), which every reader copes with.
 */
export async function ensureProviderCatalog(force = false): Promise<void> {
    if (!force && Date.now() - loadedAt < SNAPSHOT_TTL_MS) return;
    if (inFlight) return inFlight;
    inFlight = (async () => {
        try {
            if (!seeded) {
                // The kept feed first, so a boot writes its records rather than
                // briefly putting the image's older ones back.
                await restoreProviderFeed();
                await seedProviderCatalog();
                seeded = true;
            }
            await loadProviderCatalog();
            loadedAt = Date.now();
        } catch (error) {
            console.error(
                "polaris: provider catalog not read:",
                error instanceof Error ? error.message : "unknown"
            );
        } finally {
            inFlight = null;
        }
    })();
    return inFlight;
}

/**
 * Read the signed provider feed and, when it carries a newer copy, write its
 * records into the store. Never throws; a feed that cannot be read leaves the
 * catalog as it is.
 */
export async function refreshCuratedProviders(): Promise<FeedRefresh> {
    return refreshProviderFeed(async () => {
        await seedProviderCatalog();
        await loadProviderCatalog();
    }).catch((error: unknown) => ({
        state: "failed" as const,
        error: error instanceof Error ? error.message : "unknown"
    }));
}

// ---------------------------------------------------------------------------
// The public index
// ---------------------------------------------------------------------------

const httpsUrl = z
    .string()
    .url()
    .max(500)
    .refine((value) => value.startsWith("https://"));

const indexModelSchema = z.object({
    id: z.string().min(1).max(200),
    name: z.string().min(1).max(200).optional(),
    tool_call: z.boolean().optional(),
    release_date: z.string().max(40).optional(),
    limit: z.object({ context: z.number().optional() }).partial().optional()
});

const indexProviderSchema = z.object({
    id: z
        .string()
        .min(1)
        .max(80)
        .regex(/^[a-z0-9][a-z0-9.-]*$/),
    name: z.string().min(1).max(120),
    env: z.array(z.string().regex(/^[A-Z][A-Z0-9_]{1,80}$/)),
    npm: z.string().max(120).optional(),
    api: httpsUrl.optional(),
    doc: httpsUrl.optional(),
    models: z.record(z.string(), z.unknown()).optional()
});

/**
 * The providers in an index download that Polaris can offer, as rows. Pure.
 *
 * Kept: a provider with exactly one variable (more is a cloud needing several
 * credentials), not deliberately excluded, not one already curated in code, and
 * with at least one model an agent can run (tools and a context window). Its
 * default is the newest such model.
 *
 * Several providers may name the same variable: a pay-per-token API, its coding
 * plan and its other region, each with an address of its own where the others'
 * keys are refused. The first keeps the variable and the rest get one of their
 * own (`ownVariable`), or the second key would overwrite the first. One that
 * also answers at an address already listed is the same provider twice.
 */
export function parseProviderIndex(
    payload: unknown,
    taken: {
        slugs: ReadonlySet<string>;
        envVars: ReadonlySet<string>;
        baseUrls?: ReadonlySet<string>;
    }
): ModelProviderSeed[] {
    if (!payload || typeof payload !== "object" || Array.isArray(payload)) return [];
    const out: ModelProviderSeed[] = [];
    const envVars = new Set(taken.envVars);
    const baseUrls = new Set(taken.baseUrls);
    for (const raw of Object.values(payload as Record<string, unknown>)) {
        if (out.length >= INDEX_MAX_PROVIDERS) break;
        const parsed = indexProviderSchema.safeParse(raw);
        if (!parsed.success) continue;
        const provider = parsed.data;
        if (provider.env.length !== 1) continue;
        if (INDEX_EXCLUDED.has(provider.id) || BUILTIN_INDEX_IDS.has(provider.id)) continue;
        if (taken.slugs.has(provider.id)) continue;
        const baseUrl = provider.api?.replace(/\/+$/, "");
        const shared = envVars.has(provider.env[0]!);
        // Without an address there is nothing to tell the two apart by.
        if (shared && (!baseUrl || baseUrls.has(baseUrl))) continue;
        const envVar = shared ? ownVariable(provider.id, envVars) : provider.env[0]!;
        if (!envVar) continue;
        const best = Object.values(provider.models ?? {})
            .map((model) => indexModelSchema.safeParse(model))
            .filter((model) => model.success)
            .map((model) => model.data)
            .filter((model) => model.tool_call === true && (model.limit?.context ?? 0) > 0)
            .sort((a, b) => (b.release_date ?? "").localeCompare(a.release_date ?? ""))[0];
        if (!best) continue;
        const wire =
            provider.npm === "@ai-sdk/openai-compatible"
                ? "openai"
                : provider.npm === "@ai-sdk/anthropic" && provider.api
                  ? "anthropic"
                  : undefined;
        envVars.add(envVar);
        if (baseUrl) baseUrls.add(baseUrl);
        out.push({
            slug: provider.id,
            name: provider.name,
            kind: "listed",
            envVar,
            summary: "", // the description says what is known; nothing more is
            docsUrl: provider.doc ?? "",
            defaultModel: {
                label: `${best.name ?? best.id} (${provider.name})`,
                slug: `${provider.id}/${best.id}`
            },
            ...(wire && baseUrl ? { baseUrl, wire } : {})
        });
    }
    return out;
}

/** A variable for a provider whose own is taken, named after its id so the same
 *  provider gets the same one from every download. Null when that is taken too. */
function ownVariable(id: string, taken: ReadonlySet<string>): string | null {
    const stem = id
        .toUpperCase()
        .replace(/[^A-Z0-9]+/g, "_")
        .replace(/^_+|_+$/g, "");
    const name = `${/^[0-9]/.test(stem) ? "AI_" : ""}${stem}_API_KEY`;
    return taken.has(name) ? null : name;
}

export type IndexDownload =
    | { state: "fresh"; payload: unknown; etag: string | null }
    | { state: "unchanged" }
    | { state: "failed"; error: string };

/**
 * Download the index, sending the validator from the last good download and
 * refusing a body past `INDEX_MAX_BYTES` (by its header and as it streams).
 */
export async function downloadModelIndex(): Promise<IndexDownload> {
    const state = await prisma.modelProviderIndexState
        .findUnique({ where: { id: STATE_ID }, select: { etag: true } })
        .catch(() => null);
    try {
        const response = await fetch(INDEX_URL, {
            signal: AbortSignal.timeout(INDEX_TIMEOUT_MS),
            headers: {
                accept: "application/json",
                ...(state?.etag ? { "if-none-match": state.etag } : {})
            },
            cache: "no-store"
        });
        if (response.status === 304) return { state: "unchanged" };
        if (!response.ok) return { state: "failed", error: `index answered ${response.status}` };
        const declared = Number(response.headers.get("content-length") ?? "0");
        if (declared > INDEX_MAX_BYTES) return { state: "failed", error: "index too large" };
        const text = await readCapped(response, INDEX_MAX_BYTES);
        if (text === null) return { state: "failed", error: "index too large" };
        return { state: "fresh", payload: JSON.parse(text), etag: response.headers.get("etag") };
    } catch (error) {
        return { state: "failed", error: error instanceof Error ? error.message : "unreachable" };
    }
}

async function readCapped(response: Response, max: number): Promise<string | null> {
    if (!response.body) return await response.text();
    const reader = response.body.getReader();
    const chunks: Uint8Array[] = [];
    let size = 0;
    for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        size += value.byteLength;
        if (size > max) {
            await reader.cancel().catch(() => undefined);
            return null;
        }
        chunks.push(value);
    }
    return Buffer.concat(chunks).toString("utf8");
}

/**
 * Store the index's providers from one download. A download with none in it is
 * a bad download, not an empty world: the stored rows stay and the failure is
 * remembered. Index rows are only ever added or updated, never removed, so a
 * provider the index drops keeps working for the keys already stored for it.
 */
export async function storeProviderIndex(
    payload: unknown,
    etag: string | null
): Promise<{ ok: boolean; providers: number; error?: string }> {
    const others = await prisma.modelProviderEntry.findMany({
        where: { source: { not: "index" } },
        select: { slug: true, envVar: true, baseUrl: true },
        take: INDEX_MAX_PROVIDERS + 2000
    });
    const taken = {
        slugs: new Set([
            ...others.map((row) => row.slug),
            ...SPEECH_PROVIDER_SEEDS.map((s) => s.slug)
        ]),
        // Index rows are rewritten from this download, so only the variables of
        // everything else are off limits; the download is deduplicated in parse.
        envVars: new Set(
            [
                ...others.map((row) => row.envVar),
                ...Object.values(BUILTIN_ENV),
                ...SPEECH_PROVIDER_SEEDS.map((s) => s.envVar)
            ].filter(Boolean)
        ),
        baseUrls: new Set(
            [
                ...others.map((row) => row.baseUrl),
                ...Object.values(PROVIDER_ENDPOINTS).map((endpoint) => endpoint.baseUrl)
            ].filter((url): url is string => Boolean(url))
        )
    };
    const providers = parseProviderIndex(payload, taken);
    if (providers.length === 0) {
        await rememberIndex({ lastError: "index carried no usable provider" });
        return { ok: false, providers: 0, error: "index carried no usable provider" };
    }
    const rows = providers.map((seed) => providerToRow(seed, "index", 200));
    for (let i = 0; i < rows.length; i += 100) {
        await prisma.$transaction(
            rows.slice(i, i + 100).map((row) =>
                prisma.modelProviderEntry.upsert({
                    where: { slug: row.slug },
                    create: row,
                    update: row
                })
            )
        );
    }
    // A provider the index stopped carrying is deprecated, not deleted: the
    // keys already stored for it keep working, nobody new is offered it, and it
    // comes back on its own the day the index lists it again (the upsert above
    // writes it active).
    await deprecateUnlisted(rows.map((row) => row.slug));
    await rememberIndex({ etag, refreshedAt: new Date(), providers: rows.length, lastError: null });
    await loadProviderCatalog().catch(() => undefined);
    return { ok: true, providers: rows.length };
}

/** Mark the index rows not in `listed` as deprecated, from today. */
export async function deprecateUnlisted(listed: readonly string[]): Promise<number> {
    const result = await prisma.modelProviderEntry.updateMany({
        where: { source: "index", status: "active", slug: { notIn: [...listed] } },
        data: {
            status: "deprecated",
            statusSince: new Date().toISOString().slice(0, 10),
            statusReason: "unlisted",
            replacedBy: null
        }
    });
    return result.count;
}

async function rememberIndex(data: {
    etag?: string | null;
    refreshedAt?: Date;
    providers?: number;
    lastError: string | null;
}): Promise<void> {
    await prisma.modelProviderIndexState
        .upsert({ where: { id: STATE_ID }, create: { id: STATE_ID, ...data }, update: data })
        .catch(() => undefined);
}

/** Note a download the index answered with "unchanged": the stored rows are
 *  current as of now, and whatever failed before has stopped failing. */
export async function noteIndexUnchanged(): Promise<void> {
    await rememberIndex({ refreshedAt: new Date(), lastError: null });
}

/** Note a failed download without touching what is stored. */
export async function noteIndexFailure(error: string): Promise<void> {
    await rememberIndex({ lastError: error.slice(0, 500) });
}

// ---------------------------------------------------------------------------
// Search
// ---------------------------------------------------------------------------

export const providerSearchSchema = z.object({
    query: z.string().trim().max(80).default(""),
    kind: z.enum(["lab", "host", "gateway", "listed", "custom"]).nullish(),
    free: z.enum(["any", "free", "trial"]).nullish(),
    /** How it is spoken to: an endpoint's wire (OpenAI- or Anthropic-compatible). */
    wire: z.enum(["openai", "anthropic"]).nullish(),
    /** Where the last page ended (`encodeProviderCursor`); absent is the start. */
    cursor: z.string().max(400).nullish(),
    /** The providers the reader already holds a key for: listed first on the
     *  first page, deprecated or not, and left out of the pages after it. */
    connected: z.array(z.string().min(1).max(80)).max(200).default([]),
    take: z.number().int().min(1).max(50).default(24)
});

export type ProviderSearch = z.input<typeof providerSearchSchema>;

/** One provider as a picker row. */
export interface ProviderHit {
    slug: string;
    name: string;
    kind: string;
    source: string;
    freeTier: { kind: "free" | "trial"; note: string } | null;
    logo: string | null;
    status: ProviderLifecycle | null;
    /** The reader holds a key for it. */
    connected: boolean;
}

/**
 * Where a page ended, as the sort key of its last row. Keyset rather than an
 * offset: the database seeks straight to the row on the `(status, rank, name,
 * slug)` index, so page ten thousand costs what page one does. Opaque to the
 * browser, and checked when it comes back.
 */
const cursorSchema = z.tuple([z.number().int(), z.string().max(200), z.string().max(80)]);

export function encodeProviderCursor(row: { rank: number; name: string; slug: string }): string {
    return Buffer.from(JSON.stringify([row.rank, row.name, row.slug])).toString("base64url");
}

export function decodeProviderCursor(
    cursor: string
): { rank: number; name: string; slug: string } | null {
    try {
        const parsed = cursorSchema.safeParse(
            JSON.parse(Buffer.from(cursor, "base64url").toString("utf8"))
        );
        return parsed.success
            ? { rank: parsed.data[0], name: parsed.data[1], slug: parsed.data[2] }
            : null;
    } catch {
        return null;
    }
}

/** The filters a search asks for, as a `where`. Pure. */
export function providerSearchWhere(search: z.output<typeof providerSearchSchema>): {
    AND: Prisma.ModelProviderEntryWhereInput[];
} {
    const words = search.query.toLowerCase().split(/\s+/).filter(Boolean).slice(0, 5);
    return {
        AND: [
            ...words.map((word) => ({
                OR: searchForms(word).map((form) => ({ searchText: { contains: form } }))
            })),
            ...(search.kind === "custom"
                ? [{ source: "custom" }]
                : search.kind
                  ? [{ kind: search.kind }]
                  : []),
            ...(search.free === "any"
                ? [{ freeKind: { not: null } }]
                : search.free
                  ? [{ freeKind: search.free }]
                  : []),
            ...(search.wire ? [{ wire: search.wire }] : [])
        ]
    };
}

/**
 * One page of the catalog, filtered and searched in the database.
 *
 * Ranked the way a store ranks: what the reader already connected first, then
 * the hand-written providers, the curated ones, operator-added and finally the
 * long tail from the public index (`rank`), by name within each. A provider
 * that is deprecated or removed is never offered to somebody connecting a new
 * key; it is listed only to a reader who already holds one, with its notice.
 * `next` is the cursor of the following page, or null on the last.
 */
export async function searchProviderCatalog(
    input: ProviderSearch
): Promise<{ hits: ProviderHit[]; next: string | null }> {
    const search = providerSearchSchema.parse(input);
    const filters = providerSearchWhere(search);
    const connected = [...new Set(search.connected)];
    const after = search.cursor ? decodeProviderCursor(search.cursor) : null;
    if (search.cursor && !after) return { hits: [], next: null };

    const pinned =
        !after && connected.length > 0
            ? await prisma.modelProviderEntry.findMany({
                  where: { AND: [...filters.AND, { slug: { in: connected } }] },
                  select: HIT_SELECT,
                  orderBy: [{ rank: "asc" }, { name: "asc" }, { slug: "asc" }],
                  take: connected.length
              })
            : [];
    const rows = await prisma.modelProviderEntry.findMany({
        where: {
            AND: [
                ...filters.AND,
                { status: "active" },
                ...(connected.length > 0 ? [{ slug: { notIn: connected } }] : []),
                ...(after
                    ? [
                          {
                              OR: [
                                  { rank: { gt: after.rank } },
                                  { rank: after.rank, name: { gt: after.name } },
                                  { rank: after.rank, name: after.name, slug: { gt: after.slug } }
                              ]
                          }
                      ]
                    : [])
            ]
        },
        select: HIT_SELECT,
        orderBy: [{ rank: "asc" }, { name: "asc" }, { slug: "asc" }],
        take: search.take + 1
    });
    const page = rows.slice(0, search.take);
    const last = page[page.length - 1];
    return {
        hits: [...pinned.map((row) => toHit(row, true)), ...page.map((row) => toHit(row, false))],
        next: rows.length > search.take && last ? encodeProviderCursor(last) : null
    };
}

const HIT_SELECT = {
    slug: true,
    name: true,
    kind: true,
    source: true,
    rank: true,
    freeKind: true,
    freeNote: true,
    logo: true,
    status: true,
    statusSince: true,
    statusReason: true,
    replacedBy: true
} as const;

type HitRow = {
    slug: string;
    name: string;
    kind: string;
    source: string;
    rank: number;
    freeKind: string | null;
    freeNote: string | null;
    logo: string | null;
    status: string;
    statusSince: string | null;
    statusReason: string | null;
    replacedBy: string | null;
};

function toHit(row: HitRow, connected: boolean): ProviderHit {
    return {
        slug: row.slug,
        name: row.name,
        kind: row.kind,
        source: row.source,
        freeTier:
            row.freeKind === "free" || row.freeKind === "trial"
                ? { kind: row.freeKind, note: row.freeNote ?? "" }
                : null,
        logo: row.logo,
        status: lifecycleOf(row) ?? null,
        connected
    };
}

/** These providers as picker rows, for a picker naming a value it has not listed. */
export async function providerHits(slugs: readonly string[]): Promise<ProviderHit[]> {
    const unique = [...new Set(slugs)].slice(0, 50);
    if (unique.length === 0) return [];
    const rows = await prisma.modelProviderEntry.findMany({
        where: { slug: { in: unique } },
        select: HIT_SELECT
    });
    return rows.map((row) => toHit(row, false));
}

/** The most operator-added providers listed on the admin screen. */
export const CUSTOM_PROVIDERS_LISTED = 200;

/** One operator-added provider, as the admin screen lists it. */
export interface CustomProviderView {
    slug: string;
    name: string;
    baseUrl: string;
    wire: "openai" | "anthropic";
    envVar: string;
    defaultModel: string;
    /** Keys stored for it, by anybody: removing it strands them. */
    keys: number;
    /** It answers without a key, for everybody here. */
    keyless: boolean;
}

/** The operator-added providers, newest last, with how many keys each holds. */
export async function listCustomProviders(): Promise<CustomProviderView[]> {
    const rows = await prisma.modelProviderEntry.findMany({
        where: { source: "custom" },
        select: {
            slug: true,
            name: true,
            baseUrl: true,
            wire: true,
            envVar: true,
            defaultModelSlug: true
        },
        orderBy: { createdAt: "asc" },
        take: CUSTOM_PROVIDERS_LISTED
    });
    if (rows.length === 0) return [];
    const counts = await prisma.userModelKey.groupBy({
        by: ["provider"],
        where: { provider: { in: rows.map((row) => row.slug) } },
        _count: { _all: true }
    });
    const keys = new Map(counts.map((entry) => [entry.provider, entry._count._all]));
    const open = await customKeyless();
    return rows.map((row) => ({
        slug: row.slug,
        name: row.name,
        baseUrl: row.baseUrl ?? "",
        wire: row.wire === "anthropic" ? "anthropic" : "openai",
        envVar: row.envVar,
        defaultModel: row.defaultModelSlug.slice(row.slug.length + 1),
        keys: keys.get(row.slug) ?? 0,
        keyless: open.has(row.slug)
    }));
}

/** When the index was last read into the catalog, and the last failure. */
export async function providerIndexState(): Promise<{
    refreshedAt: string | null;
    providers: number;
    lastError: string | null;
} | null> {
    const row = await prisma.modelProviderIndexState
        .findUnique({
            where: { id: STATE_ID },
            select: { refreshedAt: true, providers: true, lastError: true }
        })
        .catch(() => null);
    if (!row) return null;
    return {
        refreshedAt: row.refreshedAt?.toISOString() ?? null,
        providers: row.providers,
        lastError: row.lastError
    };
}

/** The names of these providers, for a screen that lists keys by provider. */
export async function providerNames(slugs: readonly string[]): Promise<Record<string, string>> {
    const unique = [...new Set(slugs)].slice(0, 500);
    if (unique.length === 0) return {};
    const rows = await prisma.modelProviderEntry.findMany({
        where: { slug: { in: unique } },
        select: { slug: true, name: true }
    });
    return Object.fromEntries(rows.map((row) => [row.slug, row.name]));
}

// ---------------------------------------------------------------------------
// Operator-added providers
// ---------------------------------------------------------------------------

export {
    customProviderSchema,
    isPublicHttpsHost,
    slugifyProviderName,
    type CustomProviderInput,
    type CustomProviderRefusal
} from "@/lib/integrations/custom-provider-schema";

/** The seed a custom provider is stored as. Pure, so the rules are testable. */
export function customProviderSeed(
    input: z.output<typeof customProviderSchema>,
    existing: readonly { slug: string; envVar: string }[]
): ModelProviderSeed | CustomProviderRefusal {
    const slug = input.slug ?? slugifyProviderName(input.name);
    if (slug.length < 2) return "invalid";
    const reserved = new Set([
        ...existing.map((row) => row.slug),
        ...Object.keys(BUILTIN_ENV),
        "enigma",
        ...SPEECH_PROVIDER_SEEDS.map((s) => s.slug)
    ]);
    if (reserved.has(slug)) return "taken";
    const envs = new Set([
        ...existing.map((row) => row.envVar),
        ...Object.values(BUILTIN_ENV),
        ...SPEECH_PROVIDER_SEEDS.map((s) => s.envVar)
    ]);
    if (envs.has(input.envVar)) return "envTaken";
    return {
        slug,
        name: input.name,
        kind: "gateway",
        envVar: input.envVar,
        summary: "",
        docsUrl: input.docsUrl ?? input.baseUrl,
        probe: input.probe,
        outsideIndex: true,
        baseUrl: input.baseUrl.replace(/\/+$/, ""),
        wire: input.wire,
        defaultModel: { label: input.defaultModel, slug: `${slug}/${input.defaultModel}` }
    };
}

/** Store an operator-added provider. */
export async function addCustomProvider(
    input: unknown,
    actorId: string
): Promise<{ ok: true; slug: string } | { ok: false; reason: CustomProviderRefusal }> {
    const parsed = customProviderSchema.safeParse(input);
    if (!parsed.success) return { ok: false, reason: "invalid" };
    const existing = await prisma.modelProviderEntry.findMany({
        select: { slug: true, envVar: true },
        take: INDEX_MAX_PROVIDERS + 2000
    });
    const seed = customProviderSeed(parsed.data, [
        ...existing,
        ...catalogProviders().map((row) => ({ slug: row.slug, envVar: row.envVar }))
    ]);
    if (typeof seed === "string") return { ok: false, reason: seed };
    // Written first, so the row is never listed asking for a key it does not
    // take; a slug left over from an earlier provider is cleared the same way.
    if (parsed.data.keyless) await setCustomKeyless(seed.slug, true);
    else await setCustomKeyless(seed.slug, false).catch(() => undefined);
    await prisma.modelProviderEntry.create({
        data: { ...providerToRow(seed, "custom", 150), createdById: actorId }
    });
    await ensureProviderCatalog(true);
    // Its models are read now rather than at tomorrow's refresh, without holding
    // the screen that added it.
    void refreshEndpointModels([seed.slug]).catch(() => undefined);
    return { ok: true, slug: seed.slug };
}

/** Remove an operator-added provider. Rows from code or the index cannot be. */
export async function removeCustomProvider(slug: string): Promise<boolean> {
    const removed = await prisma.modelProviderEntry.deleteMany({
        where: { slug: slug.slice(0, 80), source: "custom" }
    });
    if (removed.count > 0) {
        await forgetEndpointModels(slug.slice(0, 80));
        await setCustomKeyless(slug.slice(0, 80), false).catch(() => undefined);
    }
    await ensureProviderCatalog(true);
    return removed.count > 0;
}
