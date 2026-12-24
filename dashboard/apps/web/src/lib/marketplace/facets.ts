/**
 * What the filter bar offers and how many models each choice holds: the
 * catalog's own figures, not the figures under the filters already set. They
 * move once a day with the refresh, so one read serves everybody for a while.
 *
 * Server-only.
 */

import { prisma } from "@polaris/db";
import { MARKET_HOSTS, MARKET_KINDS } from "@/lib/marketplace/search";

export interface MarketFacets {
    total: number;
    kinds: Record<string, number>;
    hosts: Record<string, number>;
    openWeights: number;
    /** The licenses most models carry, most common first. */
    licenses: { name: string; count: number }[];
}

const TTL_MS = 10 * 60 * 1000;
const LICENSES = 24;

let cached: { at: number; facets: MarketFacets } | null = null;

async function read(): Promise<MarketFacets> {
    const [total, kinds, licenses, openWeights, ...hosts] = await Promise.all([
        prisma.modelMarketEntry.count(),
        prisma.modelMarketEntry.groupBy({ by: ["kind"], _count: { _all: true } }),
        prisma.modelMarketEntry.groupBy({
            by: ["license"],
            where: { license: { not: "" } },
            _count: { _all: true },
            orderBy: { _count: { license: "desc" } },
            take: LICENSES
        }),
        prisma.modelMarketEntry.count({ where: { openWeights: true } }),
        ...MARKET_HOSTS.map(host => prisma.modelMarketEntry.count({ where: { hosts: { contains: `,${host},` } } }))
    ]);
    return {
        total,
        kinds: Object.fromEntries(MARKET_KINDS.map(kind => [kind, kinds.find(row => row.kind === kind)?._count._all ?? 0])),
        hosts: Object.fromEntries(MARKET_HOSTS.map((host, at) => [host, hosts[at] ?? 0])),
        openWeights,
        licenses: licenses.map(row => ({ name: row.license, count: row._count._all }))
    };
}

export async function marketFacets(): Promise<MarketFacets> {
    if (cached && Date.now() - cached.at < TTL_MS) return cached.facets;
    const facets = await read();
    cached = { at: Date.now(), facets };
    return facets;
}
