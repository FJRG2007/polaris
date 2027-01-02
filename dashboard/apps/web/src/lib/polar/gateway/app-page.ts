/**
 * What an app's page reads: the app, its keys and tokens, and what it did in
 * the last days. Every query names the owner or the owner's own profile, reads
 * a window on the `[profileId, createdAt]` index and is bounded.
 *
 * Server-only.
 */

import { prisma } from "@polaris/db";
import { readAppRules } from "@/lib/polar/gateway/app-rules";
import type { GatewayProfile } from "@/lib/polar/gateway/profiles";

export const APP_USAGE_DAYS = 30;
const KEYS_MOST = 100;
const GROUPS_MOST = 50;
const TAGS_SHOWN = 20;
const RECENT = 20;

export interface AppKeyView {
    id: string;
    kind: "api_key" | "url_token";
    name: string;
    hint: string;
    live: boolean;
    lastUsedAt: string | null;
}

export interface AppUsageView {
    requests: number;
    inputTokens: number;
    outputTokens: number;
    costUsd: number;
    errors: number;
    errorKinds: { kind: string; count: number }[];
    /** Mean time of a whole answer, ms; null before any was timed. */
    answerMs: number | null;
    firstTokenMs: number | null;
    connections: { provider: string; keyId: string | null; requests: number; costUsd: number }[];
    tags: { tag: string; requests: number; tokens: number; costUsd: number }[];
    recent: {
        id: string;
        at: string;
        provider: string;
        model: string;
        tokens: number;
        costUsd: number | null;
        answerMs: number | null;
        fallbacks: number;
        cached: boolean;
        tags: string[];
    }[];
}

export interface AppPageData {
    profile: GatewayProfile & { orgId: string | null };
    keys: AppKeyView[];
    usage: AppUsageView;
}

async function appKeys(userId: string, profileId: string): Promise<AppKeyView[]> {
    const [keys, tokens] = await Promise.all([
        prisma.polarGatewayKey.findMany({
            where: { userId, profileId },
            orderBy: { createdAt: "desc" },
            take: KEYS_MOST,
            select: {
                apiKey: {
                    select: {
                        id: true,
                        name: true,
                        prefix: true,
                        tail: true,
                        revokedAt: true,
                        enabled: true,
                        expiresAt: true,
                        lastUsedAt: true
                    }
                }
            }
        }),
        prisma.polarGatewayToken.findMany({
            where: { userId, profileId },
            orderBy: { createdAt: "desc" },
            take: KEYS_MOST,
            select: { id: true, name: true, prefix: true, tail: true, revokedAt: true, lastUsedAt: true }
        })
    ]);
    const now = Date.now();
    return [
        ...keys.map(({ apiKey }) => ({
            id: apiKey.id,
            kind: "api_key" as const,
            name: apiKey.name,
            hint: `${apiKey.prefix}…${apiKey.tail ?? ""}`,
            live:
                !apiKey.revokedAt &&
                apiKey.enabled &&
                (!apiKey.expiresAt || apiKey.expiresAt.getTime() > now),
            lastUsedAt: apiKey.lastUsedAt?.toISOString() ?? null
        })),
        ...tokens.map((token) => ({
            id: token.id,
            kind: "url_token" as const,
            name: token.name,
            hint: `${token.prefix}…${token.tail}`,
            live: !token.revokedAt,
            lastUsedAt: token.lastUsedAt?.toISOString() ?? null
        }))
    ];
}

async function appUsageView(profileId: string, now: Date): Promise<AppUsageView> {
    const since = new Date(now.getTime() - APP_USAGE_DAYS * 86_400_000);
    const where = { profileId, createdAt: { gte: since } };
    const [totals, connections, errors, tags, recent] = await Promise.all([
        prisma.polarUsage.aggregate({
            where,
            _count: { _all: true },
            _sum: { inputTokens: true, outputTokens: true, costUsd: true },
            _avg: { answerMs: true, firstTokenMs: true }
        }),
        prisma.polarUsage.groupBy({
            by: ["provider", "keyId"],
            where,
            _count: { _all: true },
            _sum: { costUsd: true },
            orderBy: { _count: { provider: "desc" } },
            take: GROUPS_MOST
        }),
        prisma.polarAppError.groupBy({
            by: ["kind"],
            where: { profileId, day: { gte: since } },
            _sum: { count: true },
            orderBy: { _sum: { count: "desc" } },
            take: GROUPS_MOST
        }),
        prisma.$queryRaw<{ tag: string; requests: number; tokens: number; cost: number }[]>`
            SELECT tag,
                   count(*)::int AS requests,
                   coalesce(sum("inputTokens" + "outputTokens"), 0)::float8 AS tokens,
                   coalesce(sum("costUsd"), 0)::float8 AS cost
            FROM "PolarUsage", unnest("tags") AS tag
            WHERE "profileId" = ${profileId}::uuid AND "createdAt" >= ${since}
            GROUP BY tag ORDER BY requests DESC LIMIT ${TAGS_SHOWN}`,
        prisma.polarUsage.findMany({
            where: { profileId },
            orderBy: { createdAt: "desc" },
            take: RECENT,
            select: {
                id: true,
                createdAt: true,
                provider: true,
                model: true,
                inputTokens: true,
                outputTokens: true,
                costUsd: true,
                answerMs: true,
                fallbacks: true,
                cached: true,
                tags: true
            }
        })
    ]);
    const errorKinds = errors.map((row) => ({ kind: row.kind, count: row._sum.count ?? 0 }));
    return {
        requests: totals._count._all,
        inputTokens: totals._sum.inputTokens ?? 0,
        outputTokens: totals._sum.outputTokens ?? 0,
        costUsd: totals._sum.costUsd ?? 0,
        errors: errorKinds.reduce((sum, row) => sum + row.count, 0),
        errorKinds,
        answerMs: totals._avg.answerMs === null ? null : Math.round(totals._avg.answerMs),
        firstTokenMs: totals._avg.firstTokenMs === null ? null : Math.round(totals._avg.firstTokenMs),
        connections: connections.map((row) => ({
            provider: row.provider,
            keyId: row.keyId,
            requests: row._count._all,
            costUsd: row._sum.costUsd ?? 0
        })),
        tags: tags.map((row) => ({
            tag: row.tag,
            requests: row.requests,
            tokens: row.tokens,
            costUsd: row.cost
        })),
        recent: recent.map((row) => ({
            id: row.id,
            at: row.createdAt.toISOString(),
            provider: row.provider,
            model: row.model,
            tokens: row.inputTokens + row.outputTokens,
            costUsd: row.costUsd,
            answerMs: row.answerMs,
            fallbacks: row.fallbacks,
            cached: row.cached,
            tags: row.tags
        }))
    };
}

/** One of this person's apps with what its page shows, or null. */
export async function appPageData(
    userId: string,
    profileId: string,
    now = new Date()
): Promise<AppPageData | null> {
    const row = await prisma.polarGatewayProfile.findFirst({
        where: { id: profileId, userId },
        select: {
            id: true,
            name: true,
            systemPrompt: true,
            model: true,
            monthlyTokens: true,
            monthlyRequests: true,
            monthlyUsd: true,
            app: true,
            logo: true,
            orgId: true
        }
    });
    if (!row) return null;
    const [keys, usage] = await Promise.all([appKeys(userId, row.id), appUsageView(row.id, now)]);
    return { profile: { ...row, app: readAppRules(row.app) }, keys, usage };
}
