/**
 * Marketplace search. Everything filters and pages in the database: one round
 * trip, selected columns, and the cursor is a row id the database seeks to.
 */

import { z } from "zod";
import type { Prisma } from "@polaris/db";
import { FAST_TPS, SLOW_TPS } from "@/lib/marketplace/speed";

export const MARKET_KINDS = ["text", "voice", "tts", "stt", "image", "embedding", "other"] as const;
export const MARKET_SPEEDS = ["fast", "ok", "slow", "unmeasured"] as const;
/** What a model can do, only as far as the sources say: modalities, context, and the capability tags `normalize.ts` stores. */
export const MARKET_CAPABILITIES = [
    "vision",
    "tools",
    "reasoning",
    "structured",
    "longContext",
    "audio",
    "files"
] as const;
export type MarketCapability = (typeof MARKET_CAPABILITIES)[number];
/** The smallest context window called long. */
export const LONG_CONTEXT = 128_000;
export const MARKET_HOSTS = ["bedrock", "huggingface", "hfrouter", "vps"] as const;
/** Where a model can run: downloaded to the person's computer or a server (a GGUF build on the Hub), or a provider's cloud. */
export const MARKET_RUNS_ON = ["computer", "server", "cloud"] as const;
/** Size bands in billions of parameters: [from, below). */
export const MARKET_SIZES = {
    small: [0, 4],
    medium: [4, 15],
    large: [15, 40],
    huge: [40, null]
} as const satisfies Record<string, readonly [number, number | null]>;
export type MarketSize = keyof typeof MARKET_SIZES;
const SIZE_NAMES = Object.keys(MARKET_SIZES) as [MarketSize, ...MarketSize[]];

/**
 * The columns the table sorts by, each a stored column the database orders.
 * A number nobody published is null and a word nobody published is empty:
 * either way it is unknown, and unknown rows always come after the known ones,
 * whichever way the column is sorted.
 */
export const MARKET_SORTS = {
    name: { field: "name", text: true },
    maker: { field: "maker", text: true },
    context: { field: "contextTokens", text: false },
    maxOutput: { field: "maxOutputTokens", text: false },
    maxInput: { field: "maxInputTokens", text: false },
    priceIn: { field: "priceIn", text: false },
    priceCachedIn: { field: "priceCachedIn", text: false },
    priceOut: { field: "priceOut", text: false },
    speed: { field: "tokensPerSec", text: false },
    license: { field: "license", text: true },
    score: { field: "score", text: false },
    released: { field: "releasedAt", text: false }
} as const satisfies Record<
    string,
    { field: keyof Prisma.ModelMarketEntryWhereInput; text: boolean }
>;
export type MarketSortBy = keyof typeof MARKET_SORTS;
const SORT_NAMES = Object.keys(MARKET_SORTS) as [MarketSortBy, ...MarketSortBy[]];

export const marketSortSchema = z.object({
    by: z.enum(SORT_NAMES),
    dir: z.enum(["asc", "desc"])
});
export type MarketSort = z.infer<typeof marketSortSchema>;

/** One value, as before, or several that widen the match (a person ticking two types). */
function oneOrMany<T extends z.ZodTypeAny>(item: T, max: number) {
    return z.union([item, z.array(item).max(max)]).nullish();
}

function listOf<T>(value: T | T[] | null | undefined): T[] {
    return value === null || value === undefined ? [] : Array.isArray(value) ? value : [value];
}

export const marketSearchSchema = z.object({
    q: z.string().trim().max(100).default(""),
    kind: oneOrMany(z.enum(MARKET_KINDS), MARKET_KINDS.length),
    source: z.enum(["models.dev", "openrouter", "huggingface", "bedrock"]).nullish(),
    host: oneOrMany(z.enum(MARKET_HOSTS), MARKET_HOSTS.length),
    runsOn: oneOrMany(z.enum(MARKET_RUNS_ON), MARKET_RUNS_ON.length),
    size: oneOrMany(z.enum(SIZE_NAMES), SIZE_NAMES.length),
    openWeights: z.boolean().nullish(),
    uncensored: z.boolean().nullish(),
    speed: oneOrMany(z.enum(MARKET_SPEEDS), MARKET_SPEEDS.length),
    minContext: z.number().int().min(0).max(100_000_000).nullish(),
    maxPriceIn: z.number().min(0).max(100_000).nullish(),
    minScore: z.number().min(0).max(100).nullish(),
    // Every capability named must be there; any of the providers named may match.
    capability: z.array(z.enum(MARKET_CAPABILITIES)).max(MARKET_CAPABILITIES.length).nullish(),
    maker: z.array(z.string().trim().min(1).max(80)).max(30).nullish(),
    free: z.boolean().nullish(),
    // Only what the viewer's own providers serve (`ready.ts`).
    ready: z.boolean().nullish(),
    license: oneOrMany(z.string().trim().min(1).max(60), 12),
    // A row id, or for a sorted list an encoded position (`encodeSortCursor`).
    cursor: z.string().min(1).max(1200).nullish(),
    sort: marketSortSchema.nullish(),
    take: z.number().int().min(1).max(48).default(24)
});

export type MarketSearch = z.input<typeof marketSearchSchema>;

function speedWhere(speed: (typeof MARKET_SPEEDS)[number]): Prisma.ModelMarketEntryWhereInput {
    if (speed === "fast") return { tokensPerSec: { gte: FAST_TPS } };
    if (speed === "ok") return { tokensPerSec: { gte: SLOW_TPS, lt: FAST_TPS } };
    if (speed === "slow") return { tokensPerSec: { gt: 0, lt: SLOW_TPS } };
    return { OR: [{ tokensPerSec: null }, { tokensPerSec: { lte: 0 } }] };
}

/** A model the person can download and run: a Hub repository with GGUF files, which every Ollama and llama.cpp loads. */
export const DOWNLOADABLE: Prisma.ModelMarketEntryWhereInput = {
    source: "huggingface",
    tags: { contains: ",gguf," }
};
/** A model a provider serves: every catalog but the Hub's, and the Hub models its Inference Providers serve. */
const CLOUD: Prisma.ModelMarketEntryWhereInput = {
    OR: [{ source: { not: "huggingface" } }, { hosts: { contains: ",hfrouter," } }]
};

function sizeWhere(size: MarketSize): Prisma.ModelMarketEntryWhereInput {
    const [from, below] = MARKET_SIZES[size];
    return { paramsB: below === null ? { gte: from } : { gte: from, lt: below } };
}

/** The rows that have a capability; `capabilitiesOf` reads one row by the same rules. */
export function capabilityWhere(
    capability: MarketCapability
): Prisma.ModelMarketEntryWhereInput {
    const reads = (input: string) => ({ inputs: { contains: `,${input},` } });
    const tagged = (tag: string) => ({ tags: { contains: `,${tag},` } });
    if (capability === "vision") return reads("image");
    if (capability === "audio") return reads("audio");
    if (capability === "files") return { OR: [reads("pdf"), reads("file")] };
    if (capability === "tools") return { OR: [tagged("tools"), tagged("function-calling")] };
    if (capability === "reasoning") return tagged("reasoning");
    if (capability === "structured") return tagged("structured-output");
    return { contextTokens: { gte: LONG_CONTEXT } };
}

/** No row at all. */
export const NOTHING: Prisma.ModelMarketEntryWhereInput = { id: { in: [] } };

/** Costs nothing both ways, as published; an unpublished price is not free. */
export const FREE_WHERE: Prisma.ModelMarketEntryWhereInput = { priceIn: 0, priceOut: 0 };

export function marketWhere(
    search: z.output<typeof marketSearchSchema>,
    /** What the viewer's providers serve; without it, `ready` matches nothing. */
    ready: Prisma.ModelMarketEntryWhereInput = NOTHING
): Prisma.ModelMarketEntryWhereInput {
    const all: Prisma.ModelMarketEntryWhereInput[] = [];
    if (search.ready) all.push(ready);
    if (search.q) {
        all.push({
            OR: [
                { name: { contains: search.q, mode: "insensitive" } },
                { maker: { contains: search.q, mode: "insensitive" } },
                { modelId: { contains: search.q, mode: "insensitive" } }
            ]
        });
    }
    const kinds = listOf(search.kind);
    if (kinds.length > 0) all.push({ kind: { in: kinds } });
    if (search.source) all.push({ source: search.source });
    const hosts = listOf(search.host);
    if (hosts.length > 0)
        all.push({ OR: hosts.map((host) => ({ hosts: { contains: `,${host},` } })) });
    const runsOn = listOf(search.runsOn);
    if (runsOn.length > 0) {
        const places = [
            ...(runsOn.some((place) => place !== "cloud") ? [DOWNLOADABLE] : []),
            ...(runsOn.includes("cloud") ? [CLOUD] : [])
        ];
        all.push(places.length === 1 ? places[0]! : { OR: places });
    }
    const sizes = listOf(search.size);
    if (sizes.length > 0) all.push({ OR: sizes.map(sizeWhere) });
    if (search.openWeights !== null && search.openWeights !== undefined)
        all.push({ openWeights: search.openWeights });
    if (search.uncensored) all.push({ uncensored: true });
    const speeds = listOf(search.speed);
    if (speeds.length > 0) all.push({ OR: speeds.map(speedWhere) });
    if (search.minContext) all.push({ contextTokens: { gte: search.minContext } });
    if (search.maxPriceIn !== null && search.maxPriceIn !== undefined)
        all.push({ priceIn: { lte: search.maxPriceIn } });
    for (const capability of search.capability ?? []) all.push(capabilityWhere(capability));
    if (search.maker && search.maker.length > 0) all.push({ maker: { in: search.maker } });
    if (search.free) all.push(FREE_WHERE);
    if (search.minScore) all.push({ score: { gte: search.minScore } });
    if (typeof search.license === "string")
        all.push({ license: { contains: search.license, mode: "insensitive" } });
    else if (search.license && search.license.length > 0)
        all.push({
            OR: search.license.map((license) => ({
                license: { equals: license, mode: "insensitive" as const }
            }))
        });
    return all.length === 0 ? {} : { AND: all };
}

export const MARKET_ORDER: Prisma.ModelMarketEntryOrderByWithRelationInput[] = [
    { releasedAt: { sort: "desc", nulls: "last" } },
    { id: "asc" }
];

export const MARKET_SELECT = {
    id: true,
    source: true,
    modelId: true,
    maker: true,
    name: true,
    description: true,
    inputs: true,
    outputs: true,
    kind: true,
    contextTokens: true,
    priceIn: true,
    priceOut: true,
    maxOutputTokens: true,
    maxInputTokens: true,
    priceCachedIn: true,
    tokensPerSec: true,
    speedSource: true,
    openWeights: true,
    uncensored: true,
    license: true,
    tags: true,
    score: true,
    scoreSource: true,
    hosts: true,
    paramsB: true,
    weightsRepo: true,
    releasedAt: true
} satisfies Prisma.ModelMarketEntrySelect;

export type MarketCard = Prisma.ModelMarketEntryGetPayload<{ select: typeof MARKET_SELECT }>;

/** Where a sorted page ended: among the known rows (with the last value) or the unknown ones. */
const sortCursorSchema = z.union([
    z.object({
        k: z.literal(1),
        v: z.union([z.string().max(400), z.number()]),
        id: z.string().min(1).max(300)
    }),
    z.object({ k: z.literal(0), id: z.string().min(1).max(300).optional() })
]);
export type SortCursor = z.infer<typeof sortCursorSchema>;

export function encodeSortCursor(cursor: SortCursor): string {
    return JSON.stringify(cursor);
}

/** Null for anything that is not a cursor this module wrote: the list starts again. */
export function decodeSortCursor(raw: string | null | undefined): SortCursor | null {
    if (!raw) return null;
    try {
        const parsed = sortCursorSchema.safeParse(JSON.parse(raw));
        return parsed.success ? parsed.data : null;
    } catch {
        return null;
    }
}

/** The stored value of a sort column as a cursor holds it: a date as its time. Pure. */
export function sortValueOf(value: unknown): string | number | null {
    if (value instanceof Date) return value.getTime();
    if (typeof value === "number") return value;
    return typeof value === "string" && value !== "" ? value : null;
}

function asStored(by: MarketSortBy, value: string | number): string | number | Date {
    return by === "released" && typeof value === "number" ? new Date(value) : value;
}

/** The rows a sort column knows, or does not. Pure. */
export function sortKnownWhere(
    by: MarketSortBy,
    known: boolean
): Prisma.ModelMarketEntryWhereInput {
    const { field, text } = MARKET_SORTS[by];
    const unknown = text ? "" : null;
    return known ? { NOT: { [field]: unknown } } : { [field]: unknown };
}

/**
 * The known rows after a cursor, in the sort's order with the id breaking ties.
 * Keyset rather than Prisma's own cursor, which does not page a nullable column
 * reliably. Pure.
 */
export function sortAfterWhere(
    sort: MarketSort,
    cursor: Extract<SortCursor, { k: 1 }> | null
): Prisma.ModelMarketEntryWhereInput {
    const known = sortKnownWhere(sort.by, true);
    if (!cursor) return known;
    const field = MARKET_SORTS[sort.by].field;
    const value = asStored(sort.by, cursor.v);
    return {
        AND: [
            known,
            {
                OR: [
                    { [field]: { [sort.dir === "asc" ? "gt" : "lt"]: value } },
                    { [field]: value, id: { gt: cursor.id } }
                ]
            }
        ]
    };
}

export function sortOrder(sort: MarketSort): Prisma.ModelMarketEntryOrderByWithRelationInput[] {
    return [{ [MARKET_SORTS[sort.by].field]: sort.dir }, { id: "asc" }];
}
