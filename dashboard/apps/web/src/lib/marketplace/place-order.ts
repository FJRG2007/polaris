/**
 * The two orders that depend on the machine: "Best on {machine}" and "Fastest
 * on {machine}". The figure ranked is the one on the card (`fitOn` on the same
 * context and cache type, a server's own measurement over the estimate, read
 * through `rateFit`), so the list never contradicts itself.
 *
 * Pure and client-safe.
 */

import { z } from "zod";
import type * as core from "@polaris/core";
import { rateFit } from "@/lib/polar/local-models/rating";
import type { KvCacheType } from "@/lib/polar/local-models/params";
import { fitOn, PLANNED_CONTEXT, type ModelFacts } from "@/lib/polar/local-models/facts";

export const PLACE_ORDERS = ["best", "fastest"] as const;
export type PlaceOrder = (typeof PLACE_ORDERS)[number];

/** Tokens a second from which an answer is comfortable to read as it comes. */
export const COMFORTABLE_TPS = 15;

/** The groups of "Best", in order: runs well, fits but slow, cannot run there, nothing sizes it. */
export const TIER = { well: 0, slow: 1, no: 2, unknown: 3 } as const;
export type Tier = (typeof TIER)[keyof typeof TIER];

/** What the stored column holds: a repository's facts, without the id the row already has. */
export const storedFactsSchema = z.object({
    paramsB: z.number().nullable(),
    contextLength: z.number().nullable(),
    format: z.enum(["gguf", "weights", "none"]),
    gated: z.boolean(),
    quants: z
        .array(
            z.object({
                quant: z.string().max(80),
                bits: z.number(),
                sizeBytes: z.number(),
                blocked: z.enum(["sharded", "ambiguous", "mlx"]).nullable()
            })
        )
        .max(200),
    projectorBytes: z.number(),
    weightsBytes: z.number(),
    shape: z
        .object({ layers: z.number(), kvHeads: z.number(), headDim: z.number() })
        .nullable()
});

export type StoredFacts = z.infer<typeof storedFactsSchema>;

export function storedFactsOf(facts: ModelFacts): StoredFacts {
    return {
        paramsB: facts.paramsB,
        contextLength: facts.contextLength,
        format: facts.format,
        gated: facts.gated,
        quants: facts.quants.slice(0, 200).map((quant) => ({ ...quant })),
        projectorBytes: facts.projectorBytes,
        weightsBytes: facts.weightsBytes,
        shape: facts.shape
    };
}

/** The columns of a catalog row the order reads. */
export interface RankRow {
    readonly id: string;
    readonly kind: string;
    readonly modelId: string;
    readonly weightsRepo: string;
    readonly paramsB: number | null;
    readonly contextTokens: number | null;
    readonly score: number | null;
    readonly localFacts: unknown;
}

/** The stored facts, or - for a row not read yet - its parameter count, as the card does. Pure. */
function factsOf(row: RankRow): ModelFacts {
    const id = row.weightsRepo || row.modelId;
    const stored = storedFactsSchema.safeParse(row.localFacts);
    const missing = { params: null, context: null };
    if (stored.success) return { ...stored.data, id, missing };
    return {
        id,
        paramsB: row.paramsB,
        contextLength: row.contextTokens,
        format: "none",
        gated: false,
        quants: [],
        projectorBytes: 0,
        weightsBytes: 0,
        shape: null,
        missing
    };
}

export interface Place {
    readonly hardware: core.LocalHardware;
    readonly kvCacheType: KvCacheType;
    /** Tokens a second the place measured, by lower-cased repository. */
    readonly measured?: ReadonlyMap<string, { tokensPerSecond: number }>;
}

/** Where a row stands: its group, then three figures, larger first; -1 is unknown. */
export interface Ranked {
    readonly id: string;
    readonly tier: Tier;
    readonly keys: readonly [number, number, number];
}

/** One row on one machine, in one of the two orders. Pure. */
export function rankRow(row: RankRow, place: Place, order: PlaceOrder): Ranked {
    const facts = factsOf(row);
    const runs = row.kind === "text";
    const fit = runs ? fitOn(facts, place.hardware, PLANNED_CONTEXT, place.kvCacheType) : null;
    const measured = runs
        ? (place.measured?.get(facts.id.toLowerCase())?.tokensPerSecond ?? null)
        : null;
    const rated = rateFit(fit, measured);
    const speed = rated?.tokensPerSecond ?? 0;
    // No file this machine can load, or none without signing in at the publisher.
    const unloadable = fit?.unloadable === true || fit?.gated === true;
    const tier: Tier = !rated
        ? TIER.unknown
        : !rated.measured && (unloadable || fit?.memoryFits === false)
          ? TIER.no
          : speed >= COMFORTABLE_TPS
            ? TIER.well
            : TIER.slow;
    const score = row.score ?? -1;
    const params = facts.paramsB ?? -1;
    if (order === "best") return { id: row.id, tier, keys: [score, params, speed] };
    // Fastest is the speed alone: "slow" and "well" are one group.
    return { id: row.id, tier: tier === TIER.slow ? TIER.well : tier, keys: [speed, score, params] };
}

/** Negative when `a` is listed before `b`. The id breaks every tie. Pure. */
export function compareRanked(a: Ranked, b: Ranked): number {
    if (a.tier !== b.tier) return a.tier - b.tier;
    for (let at = 0; at < 3; at++) {
        const difference = b.keys[at]! - a.keys[at]!;
        if (difference !== 0) return difference;
    }
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

export function rankRows(rows: readonly RankRow[], place: Place, order: PlaceOrder): Ranked[] {
    return rows.map((row) => rankRow(row, place, order)).sort(compareRanked);
}

const cursorSchema = z.object({
    id: z.string().min(1).max(300),
    t: z.union([z.literal(0), z.literal(1), z.literal(2), z.literal(3)]),
    k: z.tuple([z.number(), z.number(), z.number()])
});

/** A position by value and id, so it survives the ranking being computed again. */
export function encodeRankCursor(last: Ranked): string {
    return JSON.stringify({ id: last.id, t: last.tier, k: last.keys });
}

/** Null for anything this module did not write: the list starts again. */
export function decodeRankCursor(raw: string | null | undefined): Ranked | null {
    if (!raw) return null;
    try {
        const parsed = cursorSchema.safeParse(JSON.parse(raw));
        return parsed.success
            ? { id: parsed.data.id, tier: parsed.data.t, keys: parsed.data.k }
            : null;
    } catch {
        return null;
    }
}

/** The page after a cursor in a ranked list. Pure. */
export function rankedPage(
    ranked: readonly Ranked[],
    cursor: string | null | undefined,
    take: number
): { ids: string[]; nextCursor: string | null } {
    const after = decodeRankCursor(cursor);
    let from = 0;
    if (after) {
        // The first entry listed after the cursor; the list is sorted.
        let high = ranked.length;
        while (from < high) {
            const middle = (from + high) >> 1;
            if (compareRanked(ranked[middle]!, after) <= 0) from = middle + 1;
            else high = middle;
        }
    }
    const page = ranked.slice(from, from + take);
    const last = page[page.length - 1];
    return {
        ids: page.map((entry) => entry.id),
        nextCursor: last && from + page.length < ranked.length ? encodeRankCursor(last) : null
    };
}
