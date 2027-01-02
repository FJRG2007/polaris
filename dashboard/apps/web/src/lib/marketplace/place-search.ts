/**
 * The marketplace ordered and narrowed by what a machine can do, over the whole
 * catalog: the matching rows that can be installed are read with only the
 * columns the order needs, ranked (`place-order.ts`), and kept a few minutes
 * per machine and filters.
 *
 * The place is always one of the person's own (`listTargets`).
 *
 * Server-only.
 */

import { prisma, type Prisma } from "@polaris/db";
import { measuredSpeeds } from "@/lib/polar/local-models/measured";
import { MARKET_SELECT, type MarketCard } from "@/lib/marketplace/search";
import { listTargets, type TargetRef } from "@/lib/polar/local-models/targets";
import {
    rankedPage,
    rankRows,
    TIER,
    type Place,
    type PlaceOrder,
    type Ranked
} from "@/lib/marketplace/place-order";

/** Rows one ranking reads, the most downloaded first. */
export const RANK_MAX_ROWS = 5000;
const TTL_MS = 3 * 60_000;
const KEPT = 60;

const kept = new Map<string, { at: number; ranked: Promise<Ranked[]> }>();

/** Rows that can be installed on a machine at all: a Hub repository holds their open weights. */
const INSTALLABLE: Prisma.ModelMarketEntryWhereInput = {
    openWeights: true,
    OR: [{ weightsRepo: { not: "" } }, { source: "huggingface" }]
};

/** The person's measured place, or null when it is not theirs or not measured. */
export async function placeOfUser(
    user: { id: string; viewingAs?: unknown },
    ref: TargetRef
): Promise<Place | null> {
    const targets = await listTargets(user, true);
    const target = targets.find((entry) => entry.kind === ref.kind && entry.id === ref.id);
    if (!target?.hardware) return null;
    const speeds = await measuredSpeeds([target]).catch(() => null);
    return {
        hardware: target.hardware,
        kvCacheType: target.kvCacheType,
        measured: speeds?.get(`${target.kind}:${target.id}`)
    };
}

/** Every matching row of the catalog in the machine's order. */
export function rankedFor(
    ref: TargetRef,
    place: Place,
    order: PlaceOrder,
    where: Prisma.ModelMarketEntryWhereInput
): Promise<Ranked[]> {
    const key = JSON.stringify([ref.kind, ref.id, place.kvCacheType, order, where]);
    const held = kept.get(key);
    if (held && Date.now() - held.at < TTL_MS) return held.ranked;
    const ranked = prisma.modelMarketEntry
        .findMany({
            where: { AND: [where, INSTALLABLE] },
            orderBy: [{ downloads: "desc" }, { id: "asc" }],
            take: RANK_MAX_ROWS,
            select: {
                id: true,
                kind: true,
                modelId: true,
                weightsRepo: true,
                paramsB: true,
                contextTokens: true,
                score: true,
                localFacts: true
            }
        })
        .then((rows) => rankRows(rows, place, order));
    kept.delete(key);
    kept.set(key, { at: Date.now(), ranked });
    // A read that failed is not an answer: the next visit asks again.
    ranked.catch(() => {
        if (kept.get(key)?.ranked === ranked) kept.delete(key);
    });
    for (const oldest of kept.keys()) {
        if (kept.size <= KEPT) break;
        kept.delete(oldest);
    }
    return ranked;
}

/** The ids of the matching rows that run well there. */
export async function runsWellIds(
    ref: TargetRef,
    place: Place,
    where: Prisma.ModelMarketEntryWhereInput
): Promise<string[]> {
    const ranked = await rankedFor(ref, place, "best", where);
    return ranked.filter((entry) => entry.tier === TIER.well).map((entry) => entry.id);
}

/** One page of the ranking, as cards, in its order. */
export async function rankedCards(
    ranked: readonly Ranked[],
    cursor: string | null | undefined,
    take: number
): Promise<{ items: MarketCard[]; nextCursor: string | null }> {
    const { ids, nextCursor } = rankedPage(ranked, cursor, take);
    if (ids.length === 0) return { items: [], nextCursor };
    const rows = await prisma.modelMarketEntry.findMany({
        where: { id: { in: ids } },
        select: MARKET_SELECT
    });
    const byId = new Map(rows.map((row) => [row.id, row]));
    return { items: ids.flatMap((id) => byId.get(id) ?? []), nextCursor };
}
