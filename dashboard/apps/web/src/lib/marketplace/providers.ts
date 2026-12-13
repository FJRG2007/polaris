/**
 * The providers that offer the same model, for the catalog table's count and
 * the model drawer's rows. The same model is the same `modelKey` (its id after
 * the last "/", lower-cased) from a source that lists providers: models.dev,
 * OpenRouter and Bedrock. A Hugging Face repository is a set of weights, not a
 * provider, so it is never counted as one.
 *
 * Measured success and latency come from what the router itself saw
 * (`PolarRouteStat`, kept for eight days), summed over the last seven. Nothing
 * is estimated: a provider nobody here has called has no figures.
 *
 * Server-only.
 */

import { prisma } from "@polaris/db";
import { targetOf } from "@/lib/marketplace/picks";
import { modelKeyOf } from "@/lib/marketplace/normalize";

/** Sources whose rows are a provider serving a model. */
export const PROVIDER_SOURCES = ["models.dev", "openrouter", "bedrock"] as const;
/** Most providers listed in the drawer for one model. */
export const PROVIDERS_MOST = 40;
const WINDOW_MS = 7 * 86_400_000;

export interface ModelProviderRow {
    id: string;
    /** The provider's name as the source gives it (models.dev's provider, "OpenRouter", "Amazon Bedrock"). */
    name: string;
    source: string;
    modelId: string;
    contextTokens: number | null;
    maxOutputTokens: number | null;
    priceIn: number | null;
    priceCachedIn: number | null;
    priceOut: number | null;
    /** What the router saw over the last seven days; null when it never called this one. */
    measured: { calls: number; successRate: number; latencyMs: number | null } | null;
}

const SOURCE_NAMES: Readonly<Record<string, string>> = {
    openrouter: "OpenRouter",
    bedrock: "Amazon Bedrock"
};

/** Provider names kept per model for the table's marks. */
export const PROVIDER_NAMES_MOST = 5;

/** The name a provider row is shown by: models.dev files the provider as the maker. Pure. */
export function providerNameOf(row: { source: string; maker: string }): string {
    return row.source === "models.dev"
        ? row.maker || row.source
        : (SOURCE_NAMES[row.source] ?? row.source);
}

/**
 * How many providers offer each model of a page, and the names of the most
 * common few, keyed by entry id. One grouped, indexed read: one group per
 * model and provider, so it is bounded by the page, not the catalog.
 */
export async function providerSummaries(
    cards: ReadonlyArray<{ id: string; modelId: string }>
): Promise<Record<string, { count: number; names: string[] }>> {
    if (cards.length === 0) return {};
    const keys = [...new Set(cards.map((card) => modelKeyOf(card.modelId)).filter(Boolean))];
    const groups = await prisma.modelMarketEntry.groupBy({
        by: ["modelKey", "source", "maker"],
        where: { modelKey: { in: keys }, source: { in: [...PROVIDER_SOURCES] } },
        _count: { _all: true }
    });
    const byKey = new Map<string, { count: number; names: Map<string, number> }>();
    for (const group of groups) {
        const held = byKey.get(group.modelKey) ?? { count: 0, names: new Map<string, number>() };
        const name = providerNameOf(group);
        held.count += group._count._all;
        held.names.set(name, (held.names.get(name) ?? 0) + group._count._all);
        byKey.set(group.modelKey, held);
    }
    return Object.fromEntries(
        cards.map((card) => {
            const held = byKey.get(modelKeyOf(card.modelId));
            const names = held
                ? [...held.names.entries()]
                      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
                      .slice(0, PROVIDER_NAMES_MOST)
                      .map(([name]) => name)
                : [];
            return [card.id, { count: held?.count ?? 0, names }];
        })
    );
}

/** How many providers offer each model of a page, keyed by entry id. */
export async function providerCounts(
    cards: ReadonlyArray<{ id: string; modelId: string }>
): Promise<Record<string, number>> {
    const summaries = await providerSummaries(cards);
    return Object.fromEntries(
        Object.entries(summaries).map(([id, summary]) => [id, summary.count])
    );
}

/** Measured success and latency from per-hour sums. Pure. */
export function measuredOf(sum: {
    successes: number;
    failures: number;
    latencyMsSum: number;
    latencyCount: number;
}): ModelProviderRow["measured"] {
    const calls = sum.successes + sum.failures;
    if (calls === 0) return null;
    return {
        calls,
        successRate: sum.successes / calls,
        latencyMs: sum.latencyCount > 0 ? sum.latencyMsSum / sum.latencyCount : null
    };
}

/** The providers of the model an entry is, cheapest first, with what the router measured. */
export async function modelProvidersOf(
    entryId: string,
    now = Date.now()
): Promise<ModelProviderRow[]> {
    const entry = await prisma.modelMarketEntry.findUnique({
        where: { id: entryId },
        select: { modelId: true }
    });
    if (!entry) return [];
    const rows = await prisma.modelMarketEntry.findMany({
        where: { modelKey: modelKeyOf(entry.modelId), source: { in: [...PROVIDER_SOURCES] } },
        orderBy: [{ priceIn: { sort: "asc", nulls: "last" } }, { id: "asc" }],
        select: {
            id: true,
            source: true,
            modelId: true,
            maker: true,
            contextTokens: true,
            maxOutputTokens: true,
            priceIn: true,
            priceCachedIn: true,
            priceOut: true
        },
        take: PROVIDERS_MOST
    });
    const targets = rows.map((row) => targetOf(row));
    const pairs = targets.filter((target) => target !== null);
    const stats =
        pairs.length === 0
            ? []
            : await prisma.polarRouteStat.groupBy({
                  by: ["provider", "model"],
                  where: {
                      hour: { gte: new Date(now - WINDOW_MS) },
                      OR: pairs.map((target) => ({
                          provider: target.provider,
                          model: target.model
                      }))
                  },
                  _sum: { successes: true, failures: true, latencyMsSum: true, latencyCount: true }
              });
    const seen = new Map(
        stats.map((stat) => [
            `${stat.provider}\u0000${stat.model}`,
            measuredOf({
                successes: stat._sum.successes ?? 0,
                failures: stat._sum.failures ?? 0,
                latencyMsSum: stat._sum.latencyMsSum ?? 0,
                latencyCount: stat._sum.latencyCount ?? 0
            })
        ])
    );
    return rows.map((row, at) => {
        const target = targets[at];
        return {
            id: row.id,
            name: providerNameOf(row),
            source: row.source,
            modelId: row.modelId,
            contextTokens: row.contextTokens,
            maxOutputTokens: row.maxOutputTokens,
            priceIn: row.priceIn,
            priceCachedIn: row.priceCachedIn,
            priceOut: row.priceOut,
            measured: target ? (seen.get(`${target.provider}\u0000${target.model}`) ?? null) : null
        };
    });
}
