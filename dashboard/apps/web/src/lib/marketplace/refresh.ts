/**
 * Keeps the marketplace table current from the public catalogs. A source that
 * fails leaves its rows as they were and records why; one bad source never
 * blocks the others.
 *
 * Prior art: the same capped, timed, no-store download the provider catalog uses.
 * Sources: https://models.dev/api.json, https://openrouter.ai/api/v1/models,
 * https://huggingface.co/docs/hub/api (Link header paging). enigma:allow-private-value (public API host)
 */

import type { z } from "zod";
import { prisma, type Prisma } from "@polaris/db";
import {
    HUB_EXPAND,
    HUB_PIPELINES,
    modelKeyOf,
    normalizeHub,
    normalizeModelsDev,
    normalizeOpenRouter,
    type MarketRow
} from "@/lib/marketplace/normalize";
import {
    decodeSortCursor,
    encodeSortCursor,
    MARKET_ORDER,
    MARKET_SELECT,
    MARKET_SORTS,
    marketWhere,
    sortAfterWhere,
    sortKnownWhere,
    sortOrder,
    sortValueOf,
    type MarketCard,
    type MarketSort,
    type marketSearchSchema
} from "@/lib/marketplace/search";

const MAX_BYTES = 40 * 1024 * 1024;
const TIMEOUT_MS = 30_000;
const HUB_PAGES = 3;
const HUB_PAGE_SIZE = 100;

async function download(url: string): Promise<{ json: unknown; next: string | null }> {
    const response = await fetch(url, {
        cache: "no-store",
        signal: AbortSignal.timeout(TIMEOUT_MS),
        headers: { accept: "application/json" }
    });
    if (!response.ok) throw new Error(`${new URL(url).host} answered ${response.status}`);
    const length = Number(response.headers.get("content-length") ?? 0);
    if (length > MAX_BYTES) throw new Error("catalog too large");
    const text = await response.text();
    if (text.length > MAX_BYTES) throw new Error("catalog too large");
    const link = response.headers.get("link") ?? "";
    const next = /<([^>]+)>;\s*rel="next"/.exec(link)?.[1] ?? null;
    return { json: JSON.parse(text) as unknown, next };
}

async function hubPages(first: string, served: boolean): Promise<MarketRow[]> {
    const rows: MarketRow[] = [];
    let url: string | null = first;
    for (let page = 0; page < HUB_PAGES && url; page++) {
        const { json, next } = await download(url);
        rows.push(...normalizeHub(json, served));
        url = next && next.startsWith("https://huggingface.co/") ? next : null; // enigma:allow-private-value - public API host
    }
    return rows;
}

/**
 * Per task, the models Inference Providers serves come first (the Hub's
 * `inference_provider=all` filter), so when the same model is also in the plain
 * downloads list the served row is the one stored.
 */
async function hubRows(): Promise<MarketRow[]> {
    const rows: MarketRow[] = [];
    for (const pipeline of HUB_PIPELINES) {
        // Asking for the size, GGUF summary and card data costs nothing extra and fills
        // parameters, context and license without a read per repository.
        const expand = HUB_EXPAND.map((field) => `&expand[]=${field}`).join("");
        const base = `https://huggingface.co/api/models?pipeline_tag=${encodeURIComponent(pipeline)}&sort=downloads&direction=-1&limit=${HUB_PAGE_SIZE}${expand}`; // enigma:allow-private-value - public API host
        // A failed served list only loses the "served" mark; the model list itself still loads.
        rows.push(...(await hubPages(`${base}&inference_provider=all`, true).catch(() => [])));
        rows.push(...(await hubPages(base, false)));
    }
    return rows;
}

const SOURCES: ReadonlyArray<{ id: string; load: () => Promise<MarketRow[]> }> = [
    {
        id: "models.dev",
        load: async () => normalizeModelsDev((await download("https://models.dev/api.json")).json)
    },
    {
        id: "openrouter",
        load: async () =>
            normalizeOpenRouter((await download("https://openrouter.ai/api/v1/models")).json)
    },
    { id: "huggingface", load: hubRows }
];

/**
 * What one row writes when it is new, and when it is already stored. A merged
 * source keeps the hosts another source already stamped. A context, license or
 * weights link the source does not say keeps what is stored (the background
 * job's facts) instead of erasing it, and a size read off the name never
 * replaces one the publisher's own files gave. Pure.
 */
export function upsertOf(row: MarketRow) {
    const { id, contextTokens, paramsB, paramsPublished, weightsRepo, license, ...rest } = row;
    const create = {
        ...rest,
        id,
        contextTokens,
        license,
        paramsB: paramsB ?? null,
        weightsRepo: weightsRepo ?? ""
    };
    const update = {
        ...rest,
        ...(contextTokens !== null ? { contextTokens } : {}),
        ...(paramsB !== null && paramsB !== undefined && paramsPublished ? { paramsB } : {}),
        ...(license ? { license } : {}),
        ...(weightsRepo ? { weightsRepo } : {})
    };
    return { id, modelKey: modelKeyOf(row.modelId), create, update };
}

/** Write rows in batches; a row already stored is updated in place. */
export async function storeRows(rows: MarketRow[]): Promise<void> {
    const seen = new Set<string>();
    const unique = rows.filter((row) => (seen.has(row.id) ? false : (seen.add(row.id), true)));
    for (let i = 0; i < unique.length; i += 200) {
        await prisma.$transaction(
            unique.slice(i, i + 200).map((row) => {
                const { id, modelKey, create, update } = upsertOf(row);
                return prisma.modelMarketEntry.upsert({
                    where: { id },
                    create: { ...create, modelKey },
                    update: { ...update, modelKey, seenAt: new Date() }
                });
            })
        );
    }
}

export async function refreshMarketplace(): Promise<{ stored: number; failed: string[] }> {
    let stored = 0;
    const failed: string[] = [];
    for (const source of SOURCES) {
        try {
            const rows = await source.load();
            if (rows.length === 0) throw new Error("no models in the answer");
            await storeRows(rows);
            // Rows the source no longer lists are dropped, so a retired model leaves the page.
            await prisma.modelMarketEntry.deleteMany({
                where: { source: source.id, seenAt: { lt: new Date(Date.now() - 3_600_000) } }
            });
            stored += rows.length;
            await prisma.marketIndexState.upsert({
                where: { id: source.id },
                create: {
                    id: source.id,
                    refreshedAt: new Date(),
                    models: rows.length,
                    lastError: null
                },
                update: { refreshedAt: new Date(), models: rows.length, lastError: null }
            });
        } catch (error) {
            failed.push(source.id);
            const message = error instanceof Error ? error.message.slice(0, 300) : "failed";
            await prisma.marketIndexState.upsert({
                where: { id: source.id },
                create: { id: source.id, lastError: message },
                update: { lastError: message }
            });
        }
    }
    return { stored, failed };
}

/** One page of cards, filtered and sorted in the database. */
export async function searchMarket(
    search: z.output<typeof marketSearchSchema>,
    /** The rows the viewer's providers serve, for a search narrowed to them. */
    ready?: Prisma.ModelMarketEntryWhereInput,
    /** One more condition the caller worked out, such as what runs well on a machine. */
    also?: Prisma.ModelMarketEntryWhereInput
) {
    const matched = marketWhere(search, ready);
    const filters = also ? { AND: [matched, also] } : matched;
    if (search.sort) return searchSorted(search, search.sort, filters);
    const rows = await prisma.modelMarketEntry.findMany({
        where: filters,
        orderBy: MARKET_ORDER,
        select: MARKET_SELECT,
        take: search.take + 1,
        ...(search.cursor ? { cursor: { id: search.cursor }, skip: 1 } : {})
    });
    const more = rows.length > search.take;
    const items = more ? rows.slice(0, search.take) : rows;
    return { items, nextCursor: more ? (items[items.length - 1]?.id ?? null) : null };
}

/**
 * A page of a list sorted by a column: the rows that know the column, in its
 * order, then the rows that do not, by id. A page that crosses from one to the
 * other is two bounded reads; every other page is one.
 */
async function searchSorted(
    search: z.output<typeof marketSearchSchema>,
    sort: MarketSort,
    filters: Prisma.ModelMarketEntryWhereInput
) {
    const cursor = decodeSortCursor(search.cursor);
    const field = MARKET_SORTS[sort.by].field;
    const items: MarketCard[] = [];
    if (!cursor || cursor.k === 1) {
        const known = await prisma.modelMarketEntry.findMany({
            where: { AND: [filters, sortAfterWhere(sort, cursor)] },
            orderBy: sortOrder(sort),
            select: MARKET_SELECT,
            take: search.take + 1
        });
        if (known.length > search.take) {
            const page = known.slice(0, search.take);
            const last = page[page.length - 1]!;
            const value = sortValueOf(last[field]);
            return {
                items: page,
                nextCursor:
                    value === null ? null : encodeSortCursor({ k: 1, v: value, id: last.id })
            };
        }
        items.push(...known);
    }
    const room = search.take - items.length;
    const unknown = await prisma.modelMarketEntry.findMany({
        where: {
            AND: [
                filters,
                sortKnownWhere(sort.by, false),
                ...(cursor?.k === 0 && cursor.id ? [{ id: { gt: cursor.id } }] : [])
            ]
        },
        orderBy: { id: "asc" },
        select: MARKET_SELECT,
        take: room + 1
    });
    const more = unknown.length > room;
    const drawn = unknown.slice(0, room);
    items.push(...drawn);
    // A page that ends on the last known row starts the unknown ones from the top.
    const last = drawn[drawn.length - 1];
    return {
        items,
        nextCursor: more ? encodeSortCursor(last ? { k: 0, id: last.id } : { k: 0 }) : null
    };
}
