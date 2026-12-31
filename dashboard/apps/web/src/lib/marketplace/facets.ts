/**
 * What the filter bar offers and how many models each choice holds: the
 * catalog's own figures, not the figures under the filters already set. They
 * move once a day with the refresh, so one read serves everybody for a while.
 *
 * Server-only.
 */

import { prisma, type Prisma } from "@polaris/db";
import {
    capabilityWhere,
    DOWNLOADABLE,
    FREE_WHERE,
    MARKET_CAPABILITIES,
    MARKET_HOSTS,
    MARKET_KINDS,
    type MarketCapability
} from "@/lib/marketplace/search";

export interface MarketFacets {
    total: number;
    kinds: Record<string, number>;
    hosts: Record<string, number>;
    openWeights: number;
    capabilities: Record<MarketCapability, number>;
    free: number;
    /** The providers (makers) with the most models, most first. */
    makers: { name: string; count: number }[];
    /** The licenses most models carry, most common first. */
    licenses: { name: string; count: number }[];
}

/** The catalog's figures, and the same ones for each part of it a person can
 *  narrow to, so a count beside a filter is the count of what is on screen. */
export interface PlacedFacets extends MarketFacets {
    /** Models with files to download and run. */
    install: MarketFacets;
    /** What the viewer's own providers serve; absent where it could not be read. */
    ready?: MarketFacets;
}

const TTL_MS = 10 * 60 * 1000;
const LICENSES = 24;
const MAKERS = 30;

/** Distinct sets of providers whose figures are kept; the oldest goes first. */
const KEPT = 200;
const kept = new Map<string, { at: number; facets: Promise<MarketFacets> }>();

async function read(where: Prisma.ModelMarketEntryWhereInput): Promise<MarketFacets> {
    const count = (narrowed?: Prisma.ModelMarketEntryWhereInput) =>
        prisma.modelMarketEntry.count({ where: narrowed ? { AND: [where, narrowed] } : where });
    const [total, free, openWeights, kinds, makers, licenses, capabilities, hosts] =
        await Promise.all([
            count(),
            count(FREE_WHERE),
            count({ openWeights: true }),
            prisma.modelMarketEntry.groupBy({ by: ["kind"], where, _count: { _all: true } }),
            prisma.modelMarketEntry.groupBy({
                by: ["maker"],
                where: { AND: [where, { maker: { not: "" } }] },
                _count: { _all: true },
                orderBy: { _count: { maker: "desc" } },
                take: MAKERS
            }),
            prisma.modelMarketEntry.groupBy({
                by: ["license"],
                where: { AND: [where, { license: { not: "" } }] },
                _count: { _all: true },
                orderBy: { _count: { license: "desc" } },
                take: LICENSES
            }),
            Promise.all(MARKET_CAPABILITIES.map((name) => count(capabilityWhere(name)))),
            Promise.all(MARKET_HOSTS.map((host) => count({ hosts: { contains: `,${host},` } })))
        ]);
    return {
        total,
        kinds: Object.fromEntries(
            MARKET_KINDS.map((kind) => [
                kind,
                kinds.find((row) => row.kind === kind)?._count._all ?? 0
            ])
        ),
        hosts: Object.fromEntries(MARKET_HOSTS.map((host, at) => [host, hosts[at] ?? 0])),
        openWeights,
        capabilities: Object.fromEntries(
            MARKET_CAPABILITIES.map((capability, at) => [capability, capabilities[at] ?? 0])
        ) as Record<MarketCapability, number>,
        free,
        makers: makers.map((row) => ({ name: row.maker, count: row._count._all })),
        licenses: licenses.map((row) => ({ name: row.license, count: row._count._all }))
    };
}

/** One set of figures, read once for everybody who asks the same question. */
function facetsOf(where: Prisma.ModelMarketEntryWhereInput): Promise<MarketFacets> {
    const key = JSON.stringify(where);
    const held = kept.get(key);
    if (held && Date.now() - held.at < TTL_MS) return held.facets;
    const facets = read(where);
    kept.delete(key);
    kept.set(key, { at: Date.now(), facets });
    // A read that failed is not an answer: the next visit asks again.
    facets.catch(() => {
        if (kept.get(key)?.facets === facets) kept.delete(key);
    });
    for (const oldest of kept.keys()) {
        if (kept.size <= KEPT) break;
        kept.delete(oldest);
    }
    return facets;
}

/** The catalog's figures, with those of the rows this person's providers serve. */
export async function marketFacets(
    ready: Promise<Prisma.ModelMarketEntryWhereInput>
): Promise<PlacedFacets> {
    const [all, install, own] = await Promise.all([
        facetsOf({}),
        facetsOf(DOWNLOADABLE),
        ready.then(facetsOf).catch(() => undefined)
    ]);
    return { ...all, install, ...(own ? { ready: own } : {}) };
}
