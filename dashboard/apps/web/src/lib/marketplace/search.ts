/**
 * Marketplace search. Everything filters and pages in the database: one round
 * trip, selected columns, and the cursor is a row id the database seeks to.
 */

import { z } from "zod";
import type { Prisma } from "@polaris/db";
import { FAST_TPS, SLOW_TPS } from "@/lib/marketplace/speed";

export const MARKET_KINDS = ["text", "voice", "tts", "stt", "image", "embedding", "other"] as const;
export const MARKET_SPEEDS = ["fast", "ok", "slow", "unmeasured"] as const;
export const MARKET_HOSTS = ["bedrock", "huggingface", "hfrouter", "vps"] as const;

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
    openWeights: z.boolean().nullish(),
    uncensored: z.boolean().nullish(),
    speed: oneOrMany(z.enum(MARKET_SPEEDS), MARKET_SPEEDS.length),
    minContext: z.number().int().min(0).max(100_000_000).nullish(),
    maxPriceIn: z.number().min(0).max(100_000).nullish(),
    minScore: z.number().min(0).max(100).nullish(),
    license: oneOrMany(z.string().trim().min(1).max(60), 12),
    cursor: z.string().min(1).max(300).nullish(),
    take: z.number().int().min(1).max(48).default(24)
});

export type MarketSearch = z.input<typeof marketSearchSchema>;

function speedWhere(speed: (typeof MARKET_SPEEDS)[number]): Prisma.ModelMarketEntryWhereInput {
    if (speed === "fast") return { tokensPerSec: { gte: FAST_TPS } };
    if (speed === "ok") return { tokensPerSec: { gte: SLOW_TPS, lt: FAST_TPS } };
    if (speed === "slow") return { tokensPerSec: { gt: 0, lt: SLOW_TPS } };
    return { OR: [{ tokensPerSec: null }, { tokensPerSec: { lte: 0 } }] };
}

export function marketWhere(search: z.output<typeof marketSearchSchema>): Prisma.ModelMarketEntryWhereInput {
    const all: Prisma.ModelMarketEntryWhereInput[] = [];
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
    if (hosts.length > 0) all.push({ OR: hosts.map(host => ({ hosts: { contains: `,${host},` } })) });
    if (search.openWeights !== null && search.openWeights !== undefined) all.push({ openWeights: search.openWeights });
    if (search.uncensored) all.push({ uncensored: true });
    const speeds = listOf(search.speed);
    if (speeds.length > 0) all.push({ OR: speeds.map(speedWhere) });
    if (search.minContext) all.push({ contextTokens: { gte: search.minContext } });
    if (search.maxPriceIn !== null && search.maxPriceIn !== undefined) all.push({ priceIn: { lte: search.maxPriceIn } });
    if (search.minScore) all.push({ score: { gte: search.minScore } });
    if (typeof search.license === "string") all.push({ license: { contains: search.license, mode: "insensitive" } });
    else if (search.license && search.license.length > 0) all.push({ OR: search.license.map(license => ({ license: { equals: license, mode: "insensitive" as const } })) });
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
    tokensPerSec: true,
    speedSource: true,
    openWeights: true,
    uncensored: true,
    license: true,
    tags: true,
    score: true,
    scoreSource: true,
    hosts: true,
    releasedAt: true
} satisfies Prisma.ModelMarketEntrySelect;

export type MarketCard = Prisma.ModelMarketEntryGetPayload<{ select: typeof MARKET_SELECT }>;
