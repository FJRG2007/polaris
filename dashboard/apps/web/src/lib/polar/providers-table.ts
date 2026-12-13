/**
 * The providers table (`components/polar/providers-table.tsx`): one row per
 * provider an owner holds keys for - an account, an organization or the
 * deployment - with how many keys, how many are on, what the health probe last
 * said, the latest cool-down, when one was last used, this month's spend and
 * how calls spread over them.
 *
 * Aggregated in the database (`groupBy` per provider and per probe state, one
 * grouped spend read for the month) and paged, searched and sorted on the
 * server, so the screen holds one page whatever the owner has. An owner's
 * providers are bounded by the catalog, so the aggregate is read whole and the
 * page cut from it; a sort holds across every page.
 *
 * Server-only.
 */

import { z } from "zod";
import { prisma } from "@polaris/db";
import { keyStrategies } from "@/lib/agents/key-strategy";
import { SIGNIN_PREFIX } from "@/lib/agents/agent-signins";
import { ownerWhere, type KeyOwner } from "@/lib/agents/key-owner";
import { modelProviderName } from "@/lib/agents/model-key-providers";
import type { ListPage } from "@/components/paged-list/use-paged-list";
import { DEFAULT_KEY_STRATEGY, type KeyStrategy } from "@/lib/polar/router/distribution";

export const PROVIDER_SORTS = ["name", "keys", "lastUsed", "cooling", "spend"] as const;
export type ProviderSort = (typeof PROVIDER_SORTS)[number];

/** What the table is narrowed and ordered by, as it arrives from the browser. */
export const providersQuerySchema = z.object({
    q: z.string().trim().max(100).default(""),
    sort: z.enum(PROVIDER_SORTS).default("name"),
    dir: z.enum(["asc", "desc"]).default("asc")
});
export type ProvidersQuery = z.infer<typeof providersQuerySchema>;

export const DEFAULT_PROVIDERS_QUERY: ProvidersQuery = { q: "", sort: "name", dir: "asc" };

/** A page's size, and the most one request may ask for. */
export const PROVIDERS_PAGE = 50;
export const PROVIDERS_PAGE_MOST = 200;

/** Most providers one owner's aggregate holds; far past any catalog. */
const PROVIDERS_READ = 2_000;
/** Most keys whose month spend is read at once. */
const SPEND_KEYS_READ = 5_000;

/** One provider's row. */
export interface ProviderTableRow {
    slug: string;
    name: string;
    keys: number;
    enabled: number;
    /** Keys that are on and not past their end date: what a call can spend. */
    usable: number;
    /** Whether a chat of the person reading the table would reach one of
     *  them: in the key's audience, allowed the deployment's keys, and so on
     *  (`polarTestableProviders`). What decides whether Test is offered. */
    reachable: boolean;
    /** Keys by what the health probe last said. */
    probe: { ready: number; refused: number; unknown: number };
    /** The latest cool-down still running among its keys, or null. */
    coolingUntil: string | null;
    lastUsedAt: string | null;
    /** Spent this calendar month (UTC) on its keys, in US dollars; null when
     *  nothing priced was recorded. */
    monthSpendUsd: number | null;
    strategy: KeyStrategy;
    /** The first key in the owner's order, which a row opens. */
    firstKeyId: string;
}

/** The first moment of this calendar month, UTC. Pure. */
export function monthStart(now: Date): Date {
    return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
}

/** Rows narrowed by a search over slug and name, case-insensitive. Pure. */
export function searchRows(rows: readonly ProviderTableRow[], q: string): ProviderTableRow[] {
    const needle = q.trim().toLowerCase();
    if (!needle) return [...rows];
    return rows.filter(
        (row) => row.slug.toLowerCase().includes(needle) || row.name.toLowerCase().includes(needle)
    );
}

/** Rows in the asked order, ties broken by name then slug so a page boundary
 *  never moves. A missing figure sorts last either way. Pure. */
export function sortRows(
    rows: readonly ProviderTableRow[],
    sort: ProviderSort,
    dir: "asc" | "desc"
): ProviderTableRow[] {
    const sign = dir === "asc" ? 1 : -1;
    const value = (row: ProviderTableRow): number | string | null => {
        if (sort === "name") return row.name.toLowerCase();
        if (sort === "keys") return row.keys;
        if (sort === "spend") return row.monthSpendUsd;
        if (sort === "lastUsed") return row.lastUsedAt ? Date.parse(row.lastUsedAt) : null;
        return row.coolingUntil ? Date.parse(row.coolingUntil) : null;
    };
    const tie = (a: ProviderTableRow, b: ProviderTableRow) =>
        a.name.localeCompare(b.name) || a.slug.localeCompare(b.slug);
    return [...rows].sort((a, b) => {
        const left = value(a);
        const right = value(b);
        if (left === null && right === null) return tie(a, b);
        if (left === null) return 1;
        if (right === null) return -1;
        if (left < right) return -sign;
        if (left > right) return sign;
        return tie(a, b);
    });
}

/** A cursor is the offset the next page starts at. */
function offsetOf(cursor: string | null): number {
    if (!cursor || !/^\d{1,7}$/.test(cursor)) return 0;
    return Number.parseInt(cursor, 10);
}

/** Every provider row this owner has, unsorted. `reached` is the providers the
 *  reader may test; none when left out. */
export async function providerRows(
    owner: KeyOwner,
    now = new Date(),
    reached: ReadonlySet<string> = new Set()
): Promise<ProviderTableRow[]> {
    const where = { ...ownerWhere(owner), NOT: { provider: { startsWith: SIGNIN_PREFIX } } };
    const [byState, usable, firsts, strategies] = await Promise.all([
        prisma.userModelKey.groupBy({
            by: ["provider", "enabled", "probeState"],
            where,
            _count: { _all: true },
            _max: { lastUsedAt: true, coolingUntil: true },
            orderBy: { provider: "asc" },
            take: PROVIDERS_READ
        }),
        prisma.userModelKey.groupBy({
            by: ["provider"],
            where: {
                ...where,
                enabled: true,
                OR: [{ expiresAt: null }, { expiresAt: { gt: now } }]
            },
            _count: { _all: true },
            orderBy: { provider: "asc" },
            take: PROVIDERS_READ
        }),
        prisma.userModelKey.findMany({
            where,
            select: { id: true, provider: true },
            orderBy: [{ priority: "asc" }, { createdAt: "asc" }],
            distinct: ["provider"],
            take: PROVIDERS_READ
        }),
        keyStrategies(owner).catch(() => new Map<string, KeyStrategy>())
    ]);
    const spend = await monthSpend(owner, now);
    const first = new Map(firsts.map((row) => [row.provider, row.id] as const));
    const spendable = new Map(usable.map((row) => [row.provider, row._count._all] as const));
    const rows = new Map<string, ProviderTableRow>();
    for (const group of byState) {
        const firstKeyId = first.get(group.provider);
        if (!firstKeyId) continue;
        const row =
            rows.get(group.provider) ??
            ({
                slug: group.provider,
                name: modelProviderName(group.provider),
                keys: 0,
                enabled: 0,
                usable: spendable.get(group.provider) ?? 0,
                reachable: reached.has(group.provider),
                probe: { ready: 0, refused: 0, unknown: 0 },
                coolingUntil: null,
                lastUsedAt: null,
                monthSpendUsd: spend.get(group.provider) ?? null,
                strategy: strategies.get(group.provider) ?? DEFAULT_KEY_STRATEGY,
                firstKeyId
            } satisfies ProviderTableRow);
        const count = group._count._all;
        row.keys += count;
        if (group.enabled) row.enabled += count;
        const state =
            group.probeState === "ready" || group.probeState === "refused"
                ? group.probeState
                : "unknown";
        row.probe[state] += count;
        const cooling = group._max.coolingUntil;
        if (
            cooling &&
            cooling > now &&
            (!row.coolingUntil || cooling.toISOString() > row.coolingUntil)
        )
            row.coolingUntil = cooling.toISOString();
        const used = group._max.lastUsedAt;
        if (used && (!row.lastUsedAt || used.toISOString() > row.lastUsedAt))
            row.lastUsedAt = used.toISOString();
        rows.set(group.provider, row);
    }
    return [...rows.values()];
}

/** This month's priced spend on this owner's keys, by provider. */
async function monthSpend(owner: KeyOwner, now: Date): Promise<Map<string, number>> {
    const keys = await prisma.userModelKey.findMany({
        where: ownerWhere(owner),
        select: { id: true, provider: true },
        take: SPEND_KEYS_READ
    });
    if (keys.length === 0) return new Map();
    const providerOf = new Map(keys.map((key) => [key.id, key.provider] as const));
    const spent = await prisma.polarUsage
        .groupBy({
            by: ["keyId"],
            where: { keyId: { in: [...providerOf.keys()] }, createdAt: { gte: monthStart(now) } },
            _sum: { costUsd: true }
        })
        .catch((error: unknown) => {
            console.error(
                "polar providers: month spend unreadable",
                error instanceof Error ? error.message : error
            );
            return [];
        });
    const byProvider = new Map<string, number>();
    for (const row of spent) {
        const provider = row.keyId ? providerOf.get(row.keyId) : undefined;
        const cost = row._sum.costUsd;
        if (!provider || cost === null) continue;
        byProvider.set(provider, (byProvider.get(provider) ?? 0) + cost);
    }
    return byProvider;
}

/** The providers this reader may test from this owner's keys; none without a
 *  reader. Loaded on use: the access rules read far more than the table. */
async function reachedBy(viewer: string | null, owner: KeyOwner): Promise<Set<string>> {
    if (!viewer) return new Set();
    return (await import("@/lib/polar/access")).polarTestableProviders(viewer, owner);
}

/** One page of the table, read for `viewer`, whose Test it offers. */
export async function providersPage(
    owner: KeyOwner,
    query: ProvidersQuery,
    cursor: string | null,
    limit = PROVIDERS_PAGE,
    viewer: string | null = null
): Promise<ListPage<ProviderTableRow>> {
    const take = Math.min(Math.max(1, limit), PROVIDERS_PAGE_MOST);
    const offset = offsetOf(cursor);
    const rows = await providerRows(owner, new Date(), await reachedBy(viewer, owner));
    const sorted = sortRows(searchRows(rows, query.q), query.sort, query.dir);
    const items = sorted.slice(offset, offset + take);
    const end = offset + items.length;
    return { items, next: end < sorted.length ? String(end) : null };
}

/** The input a page action takes, validated. */
export const providersPageInput = z.object({
    cursor: z.string().trim().max(10).nullable().default(null),
    params: providersQuerySchema.default(DEFAULT_PROVIDERS_QUERY),
    limit: z.number().int().min(1).max(PROVIDERS_PAGE_MOST).default(PROVIDERS_PAGE)
});

/**
 * A page action's whole body for one owner the caller has already
 * established, read for the signed-in person (`actorId`): validates what the
 * browser sent and reads the page. A read that fails answers an error the
 * table words, never a stack.
 */
export async function answerProvidersPage(
    { owner, actorId }: { owner: KeyOwner; actorId: string },
    cursor: unknown,
    params: unknown,
    limit: unknown
): Promise<ListPage<ProviderTableRow> | { error: string }> {
    const parsed = providersPageInput.safeParse({ cursor, params, limit: limit ?? undefined });
    if (!parsed.success) return { error: "invalid" };
    try {
        return await providersPage(
            owner,
            parsed.data.params,
            parsed.data.cursor,
            parsed.data.limit,
            actorId
        );
    } catch (error) {
        console.error(
            "polar providers: page unreadable",
            error instanceof Error ? error.message : error
        );
        return { error: "failed" };
    }
}
