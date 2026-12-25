/**
 * How a catalog model can be used online by the person viewing it: through a
 * provider they already hold a key for (opened in Polar chat on that model),
 * or else the provider to add a key for - the cheapest that serves it, a free
 * one first. The same model is the same `modelKey` across the provider
 * sources (`providers.ts`).
 *
 * Server-only; the choice itself is `online-choice.ts`.
 */

import { prisma } from "@polaris/db";
import { targetOf } from "@/lib/marketplace/picks";
import { modelKeyOf } from "@/lib/marketplace/normalize";
import { PROVIDER_SOURCES } from "@/lib/marketplace/providers";
import { chooseOnline, type OnlineChoice, type OnlineRow } from "@/lib/marketplace/online-choice";

export type { OnlineChoice } from "@/lib/marketplace/online-choice";
import { modelProviderName } from "@/lib/agents/model-key-providers";

/** Provider rows read for one page: bounded by the page, not the catalog. */
const ROWS_MOST = 3000;

/** Each card's online choice for this person, keyed by entry id. One indexed read. */
export async function onlineChoices(
    cards: ReadonlyArray<{ id: string; source: string; modelId: string }>,
    sources: ReadonlyMap<string, unknown>
): Promise<Record<string, OnlineChoice>> {
    if (cards.length === 0) return {};
    const keys = [...new Set(cards.map((card) => modelKeyOf(card.modelId)).filter(Boolean))];
    const rows = await prisma.modelMarketEntry.findMany({
        where: { modelKey: { in: keys }, source: { in: [...PROVIDER_SOURCES] } },
        select: {
            id: true,
            source: true,
            modelId: true,
            modelKey: true,
            priceIn: true,
            priceOut: true
        },
        orderBy: { id: "asc" },
        take: ROWS_MOST
    });
    const byKey = new Map<string, OnlineRow[]>();
    for (const row of rows) {
        const list = byKey.get(row.modelKey) ?? [];
        list.push({
            id: row.id,
            target: targetOf(row),
            priceIn: row.priceIn,
            priceOut: row.priceOut
        });
        byKey.set(row.modelKey, list);
    }
    const hasKey = (provider: string) => sources.has(provider);
    return Object.fromEntries(
        cards.map((card) => {
            const own = byKey.get(modelKeyOf(card.modelId)) ?? [];
            return [card.id, chooseOnline(own, hasKey, modelProviderName)];
        })
    );
}
