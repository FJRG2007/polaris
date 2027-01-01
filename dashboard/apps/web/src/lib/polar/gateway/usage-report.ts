/**
 * What `GET /v1/usage` answers: the caller's gateway spend this calendar
 * month (UTC), in total, per provider and per key or URL token, each key with
 * the monthly ceilings of the profile it is bound to now and what is left.
 *
 * Every query is the caller's own rows (`userId`), within the month, on the
 * `[userId, createdAt]` index, and grouped in the database; the lists are
 * bounded, and names are read once per list, never per row.
 *
 * Server-only apart from `monthOf`/`nextMonthStart`.
 */

import { isCapped } from "@/lib/polar/gateway/profiles";
import { prisma } from "@polaris/db";
import { monthStart } from "@/lib/polar/usage";

/** Most providers and keys a report lists. */
const PROVIDERS_MOST = 100;
const KEYS_MOST = 200;

/** `YYYY-MM` of a moment, in UTC. Pure. */
export function monthOf(now: Date): string {
    return `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, "0")}`;
}

/** The first moment of next month, in UTC: when the ceilings start over. Pure. */
export function nextMonthStart(now: Date): Date {
    return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1));
}

export interface TokenCounts {
    input: number;
    output: number;
    total: number;
}

const counts = (input: number | null | undefined, output: number | null | undefined): TokenCounts => ({
    input: input ?? 0,
    output: output ?? 0,
    total: (input ?? 0) + (output ?? 0)
});

export interface KeyUsage {
    id: string | null;
    kind: "api_key" | "url_token" | "other";
    name: string | null;
    prefix: string | null;
    /** The credential asking for the report. */
    current: boolean;
    profile: { id: string; name: string } | null;
    requests: number;
    cachedRequests: number;
    tokens: TokenCounts;
    /** US dollars, over the calls whose model has a known price. */
    costUsd: number;
    caps: { monthlyTokens: number | null; monthlyRequests: number | null; monthlyUsd: number | null } | null;
    /** What is left under the ceilings this month; null without any. */
    remaining: { tokens: number | null; requests: number | null; usd: number | null } | null;
}

export interface UsageReport {
    object: "usage";
    month: string;
    resetsAt: string;
    requests: number;
    cachedRequests: number;
    tokens: TokenCounts;
    costUsd: number;
    byProvider: { provider: string; requests: number; tokens: TokenCounts; costUsd: number }[];
    byKey: KeyUsage[];
}

/** Sums of many small prices, without the noise adding them leaves. */
const money = (usd: number | null | undefined) => Math.round((usd ?? 0) * 1e6) / 1e6;

export async function gatewayUsageReport(
    userId: string,
    current: {
        apiKeyId: string | null;
        urlTokenId: string | null;
        /** The client profile the asking credential is bound to. A key or URL
         *  token handed to another client sees that profile's spend and its
         *  own credentials only, never the owner's whole month or the names
         *  of their other keys. */
        profileId?: string | null;
    },
    now = new Date()
): Promise<UsageReport> {
    const scoped = current.profileId ?? null;
    const where = { userId, surface: "api", createdAt: { gte: monthStart(now) }, ...(scoped ? { profileId: scoped } : {}) };
    const [totals, cached, providers, keys, cachedKeys] = await Promise.all([
        prisma.polarUsage.aggregate({ where, _count: { _all: true }, _sum: { inputTokens: true, outputTokens: true, costUsd: true } }),
        prisma.polarUsage.count({ where: { ...where, cached: true } }),
        prisma.polarUsage.groupBy({
            by: ["provider"],
            where,
            _count: { _all: true },
            _sum: { inputTokens: true, outputTokens: true, costUsd: true },
            orderBy: { _count: { provider: "desc" } },
            take: PROVIDERS_MOST
        }),
        prisma.polarUsage.groupBy({
            by: ["apiKeyId", "urlTokenId"],
            where,
            _count: { _all: true },
            _sum: { inputTokens: true, outputTokens: true, costUsd: true },
            orderBy: { _count: { apiKeyId: "desc" } },
            take: KEYS_MOST
        }),
        prisma.polarUsage.groupBy({
            by: ["apiKeyId", "urlTokenId"],
            where: { ...where, cached: true },
            _count: { _all: true },
            orderBy: { _count: { apiKeyId: "desc" } },
            take: KEYS_MOST
        })
    ]);
    const keyRows = [...keys];
    // The credential asking is listed even before it has spent anything.
    if (
        (current.apiKeyId || current.urlTokenId) &&
        !keyRows.some((row) => row.apiKeyId === current.apiKeyId && row.urlTokenId === current.urlTokenId)
    ) {
        keyRows.push({
            apiKeyId: current.apiKeyId,
            urlTokenId: current.urlTokenId,
            _count: { _all: 0 },
            _sum: { inputTokens: 0, outputTokens: 0, costUsd: 0 }
        } as (typeof keys)[number]);
    }
    const apiKeyIds = keyRows.flatMap((row) => (row.apiKeyId ? [row.apiKeyId] : []));
    const tokenIds = keyRows.flatMap((row) => (row.urlTokenId ? [row.urlTokenId] : []));
    const profileSelect = { select: { id: true, name: true, monthlyTokens: true, monthlyRequests: true, monthlyUsd: true } } as const;
    const [apiKeys, bindings, tokens] = await Promise.all([
        apiKeyIds.length > 0
            ? prisma.apiKey.findMany({ where: { userId, id: { in: apiKeyIds } }, select: { id: true, name: true, prefix: true } })
            : Promise.resolve([]),
        apiKeyIds.length > 0
            ? prisma.polarGatewayKey.findMany({
                  where: { userId, apiKeyId: { in: apiKeyIds } },
                  select: { apiKeyId: true, profile: profileSelect }
              })
            : Promise.resolve([]),
        tokenIds.length > 0
            ? prisma.polarGatewayToken.findMany({
                  where: { userId, id: { in: tokenIds } },
                  select: { id: true, name: true, prefix: true, profile: profileSelect }
              })
            : Promise.resolve([])
    ]);
    const keyById = new Map(apiKeys.map((row) => [row.id, row]));
    const bindingById = new Map(bindings.map((row) => [row.apiKeyId, row.profile]));
    const tokenById = new Map(tokens.map((row) => [row.id, row]));
    // A ceiling is the profile's, shared by every key bound to it: what is
    // left is counted from the profile's whole spend, not one key's.
    const profileIds = [
        ...new Set(
            [...bindings.map((row) => row.profile), ...tokens.map((row) => row.profile)].flatMap((profile) =>
                profile && isCapped(profile) ? [profile.id] : []
            )
        )
    ];
    const profileTotals =
        profileIds.length > 0
            ? await prisma.polarUsage.groupBy({
                  by: ["profileId"],
                  where: { userId, createdAt: where.createdAt, profileId: { in: profileIds } },
                  _count: { _all: true },
                  _sum: { inputTokens: true, outputTokens: true, costUsd: true }
              })
            : [];
    const spentBy = new Map(
        profileTotals.map((row) => [
            row.profileId,
            { requests: row._count._all, tokens: (row._sum.inputTokens ?? 0) + (row._sum.outputTokens ?? 0), usd: row._sum.costUsd ?? 0 }
        ])
    );
    const cachedBy = new Map(cachedKeys.map((row) => [`${row.apiKeyId}\u0000${row.urlTokenId}`, row._count._all]));

    const byKey = keyRows.map((row): KeyUsage => {
        const token = row.urlTokenId ? tokenById.get(row.urlTokenId) : undefined;
        const key = row.apiKeyId ? keyById.get(row.apiKeyId) : undefined;
        const profile = token?.profile ?? (row.apiKeyId ? bindingById.get(row.apiKeyId) : null) ?? null;
        const tokensUsed = counts(row._sum.inputTokens, row._sum.outputTokens);
        const requests = row._count._all;
        const capped = profile && isCapped(profile);
        const spent = (profile && spentBy.get(profile.id)) || { requests: 0, tokens: 0, usd: 0 };
        return {
            id: row.urlTokenId ?? row.apiKeyId ?? null,
            kind: row.urlTokenId ? "url_token" : row.apiKeyId ? "api_key" : "other",
            name: token?.name ?? key?.name ?? null,
            prefix: token?.prefix ?? key?.prefix ?? null,
            current: row.apiKeyId === current.apiKeyId && row.urlTokenId === current.urlTokenId,
            profile: profile ? { id: profile.id, name: profile.name } : null,
            requests,
            cachedRequests: cachedBy.get(`${row.apiKeyId}\u0000${row.urlTokenId}`) ?? 0,
            tokens: tokensUsed,
            costUsd: money(row._sum.costUsd),
            caps: capped
                ? { monthlyTokens: profile.monthlyTokens, monthlyRequests: profile.monthlyRequests, monthlyUsd: profile.monthlyUsd }
                : null,
            remaining: capped
                ? {
                      tokens: profile.monthlyTokens === null ? null : Math.max(0, profile.monthlyTokens - spent.tokens),
                      requests: profile.monthlyRequests === null ? null : Math.max(0, profile.monthlyRequests - spent.requests),
                      usd: profile.monthlyUsd === null ? null : money(Math.max(0, profile.monthlyUsd - spent.usd))
                  }
                : null
        };
    });
    return {
        object: "usage",
        month: monthOf(now),
        resetsAt: nextMonthStart(now).toISOString(),
        requests: totals._count._all,
        cachedRequests: cached,
        tokens: counts(totals._sum.inputTokens, totals._sum.outputTokens),
        costUsd: money(totals._sum.costUsd),
        byProvider: providers.map((row) => ({
            provider: row.provider,
            requests: row._count._all,
            tokens: counts(row._sum.inputTokens, row._sum.outputTokens),
            costUsd: money(row._sum.costUsd)
        })),
        byKey
    };
}
