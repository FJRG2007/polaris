/**
 * What the catalog derives from a model and from the catalog's counts: its
 * capability badges, the type tabs and the sort choices.
 *
 * Pure.
 */

import {
    LONG_CONTEXT,
    MARKET_CAPABILITIES,
    MARKET_KINDS,
    type MarketCapability,
    type MarketSort
} from "@/lib/marketplace/search";
import type { MarketFacets } from "@/lib/marketplace/facets";

type Described = { inputs: string; tags: string; contextTokens: number | null };

/** What a model can do, by the same rules the filters use (`capabilityWhere`). */
export function capabilitiesOf(model: Described): MarketCapability[] {
    const reads = (input: string) => model.inputs.includes(`,${input},`);
    const tagged = (tag: string) => model.tags.includes(`,${tag},`);
    const has: Record<MarketCapability, boolean> = {
        vision: reads("image"),
        tools: tagged("tools") || tagged("function-calling"),
        reasoning: tagged("reasoning"),
        structured: tagged("structured-output"),
        longContext: (model.contextTokens ?? 0) >= LONG_CONTEXT,
        audio: reads("audio"),
        files: reads("pdf") || reads("file")
    };
    return MARKET_CAPABILITIES.filter((capability) => has[capability]);
}

export function isDeprecated(model: Pick<Described, "tags">): boolean {
    return model.tags.includes(",deprecated,");
}

/** The types with at least one model behind them; none until the counts arrive. */
export function catalogTabs(facets: MarketFacets | null): (typeof MARKET_KINDS)[number][] {
    return facets ? MARKET_KINDS.filter((kind) => (facets.kinds[kind] ?? 0) > 0) : [];
}

export const CATALOG_SORTS = [
    { id: "newest", sort: null },
    { id: "priceIn", sort: { by: "priceIn", dir: "asc" } },
    { id: "priceOut", sort: { by: "priceOut", dir: "asc" } },
    { id: "context", sort: { by: "context", dir: "desc" } },
    { id: "name", sort: { by: "name", dir: "asc" } }
] as const satisfies readonly { id: string; sort: MarketSort | null }[];

/** Which choice a sort is; null for one only a table header can set. */
export function catalogSortOf(sort: MarketSort | null): (typeof CATALOG_SORTS)[number]["id"] | null {
    const found = CATALOG_SORTS.find(
        (option) => option.sort?.by === sort?.by && option.sort?.dir === sort?.dir
    );
    return found?.id ?? null;
}
