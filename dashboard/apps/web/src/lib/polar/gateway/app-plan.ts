/**
 * A call of an app, turned into the model that answers it: the app's own
 * per-minute and per-day ceilings, then the models it may use in its order
 * (`app-resolve.ts`), walked by the same router as every other call.
 *
 * Server-only.
 */

import { prisma } from "@polaris/db";
import { monthStart } from "@/lib/polar/usage";
import { rateLimit } from "@/lib/rate-limit-service";
import type { PolarAccess } from "@/lib/polar/access";
import { polarCredentialsFor } from "@/lib/polar/access";
import { rankCandidates } from "@/lib/polar/router/scoring";
import { hydrateCooldowns } from "@/lib/polar/cooldown-store";
import { candidateOf } from "@/lib/polar/router/profile-route";
import type { RouteAsk } from "@/lib/polar/router/profile-route";
import { statsOf, hydrateRouteStats } from "@/lib/polar/router/stats";
import { compatError, type CompatError } from "@/lib/polar/compat/errors";
import { connectionId, type AppRules } from "@/lib/polar/gateway/app-rules";
import { polarCatalogue, resolveAppModel, type ResolvedModel } from "@/lib/polar/models";
import {
    resolveApp,
    type AppCandidate,
    type AppNeeds,
    type AppRefusal,
    type AppUsage
} from "@/lib/polar/gateway/app-resolve";

const DAY_LIMIT = "This app has reached its limit for today. It resets at midnight UTC.";
const MINUTE_LIMIT = "This app has reached its limit per minute. Try again shortly.";

function dayStart(now: Date): Date {
    return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
}

/** The app's own ceilings shorter than a month; the monthly ones are the
 *  profile's columns (`gatewayAdmission`). */
export async function appAdmission(
    profileId: string,
    rules: AppRules,
    now = new Date()
): Promise<CompatError | null> {
    if (rules.minuteRequests !== null) {
        const minute = await rateLimit(`polar-app:${profileId}`, rules.minuteRequests, 60_000);
        if (!minute.ok)
            return compatError(
                "rate_limit_error",
                MINUTE_LIMIT,
                Math.max(1, Math.ceil(minute.retryAfterMs / 1000))
            );
    }
    const totals = (since: Date) =>
        prisma.polarUsage.aggregate({
            where: { profileId, createdAt: { gte: since } },
            _count: { _all: true },
            _sum: { inputTokens: true, outputTokens: true, costUsd: true }
        });
    if (rules.minuteTokens !== null) {
        const { _sum } = await totals(new Date(now.getTime() - 60_000));
        if ((_sum.inputTokens ?? 0) + (_sum.outputTokens ?? 0) >= rules.minuteTokens)
            return compatError("rate_limit_error", MINUTE_LIMIT, 60);
    }
    if (rules.dayRequests === null && rules.dayTokens === null && rules.dayUsd === null)
        return null;
    const day = await totals(dayStart(now));
    const tokens = (day._sum.inputTokens ?? 0) + (day._sum.outputTokens ?? 0);
    const spent =
        (rules.dayRequests !== null && day._count._all >= rules.dayRequests) ||
        (rules.dayTokens !== null && tokens >= rules.dayTokens) ||
        (rules.dayUsd !== null && (day._sum.costUsd ?? 0) >= rules.dayUsd);
    return spent ? compatError("rate_limit_error", DAY_LIMIT) : null;
}

/** Calls per connection today and this month, read only when a rule needs it. */
export async function appUsage(
    profileId: string,
    rules: AppRules,
    now = new Date()
): Promise<AppUsage> {
    const limited = rules.connections.some(
        (entry) => entry.dayRequests !== null || entry.maxPercent !== null
    );
    const usage = { day: new Map<string, number>(), month: new Map<string, number>(), monthTotal: 0 };
    if (!limited && rules.strategy !== "share") return usage;
    const grouped = (since: Date) =>
        prisma.polarUsage.groupBy({
            by: ["keyId", "provider"],
            where: { profileId, createdAt: { gte: since } },
            _count: { _all: true }
        });
    const [day, month] = await Promise.all([grouped(dayStart(now)), grouped(monthStart(now))]);
    const add = (into: Map<string, number>, rows: typeof day) => {
        for (const row of rows) {
            const key = connectionId(row);
            into.set(key, (into.get(key) ?? 0) + row._count._all);
        }
    };
    add(usage.day, day);
    add(usage.month, month);
    for (const row of month) usage.monthTotal += row._count._all;
    return usage;
}

/** Cheapest, fastest or balanced, with the router's own scoring. */
function rank(candidates: AppCandidate[], strategy: "cheap" | "fast" | "balanced"): AppCandidate[] {
    return rankCandidates(
        candidates,
        (entry) => ({
            candidate: candidateOf(entry.option),
            stats: statsOf(entry.option.provider, entry.option.model)
        }),
        { strategy, task: "auto", taskShare: 0, pool: "chain", random: Math.random }
    );
}

/** An app's refusal in the words and status the wire answers with. */
export function appRefusalError(refusal: AppRefusal): CompatError {
    switch (refusal.kind) {
        case "not_allowed":
        case "unknown_model": {
            const allowed = refusal.allowed.join(", ");
            const denied = refusal.kind === "not_allowed";
            return {
                ...compatError(
                    denied ? "permission_error" : "not_found_error",
                    `${denied ? "This app may not use" : "No such model:"} "${refusal.model.slice(0, 200)}". It may use: ${allowed}.`
                ),
                code: denied ? "model_not_allowed" : "model_not_found"
            };
        }
        case "none_left":
            return {
                ...compatError(
                    "permission_error",
                    "None of this app's connections is available. Open the app in Polaris and choose its connections."
                ),
                code: "app_no_connections"
            };
        case "needs":
            return {
                ...compatError(
                    "invalid_request_error",
                    "No model this app may use can take this request (tools, images or its length)."
                ),
                code: "no_capable_model"
            };
        case "limit":
            return {
                ...compatError(
                    "rate_limit_error",
                    "This app has used what its connections are allowed."
                ),
                code: "connection_limit"
            };
    }
}

export interface AppCall {
    userId: string;
    access: PolarAccess;
    profileId: string;
    rules: AppRules;
    requested: string | readonly string[];
    needs: AppNeeds;
    ask: RouteAsk;
}

export async function resolveAppCall(call: AppCall): Promise<ResolvedModel | CompatError> {
    const { userId, access, rules, profileId } = call;
    const over = await appAdmission(profileId, rules);
    if (over) return over;
    const [catalogue, usage] = await Promise.all([
        polarCatalogue(userId, access),
        appUsage(profileId, rules),
        hydrateCooldowns(userId),
        hydrateRouteStats()
    ]);
    // Which of the chosen keys the person still holds.
    const providers = [...new Set(rules.connections.filter((c) => c.keyId).map((c) => c.provider))];
    const keys = await Promise.all(
        providers.map((provider) => polarCredentialsFor(userId, provider, null, access))
    );
    const held = new Set(keys.flat().flatMap((key) => (key.keyId ? [key.keyId] : [])));
    // Plan accounts are their own provider: listed in the catalog while held.
    for (const connection of rules.connections) {
        if (connection.keyId && connection.provider.includes(connection.keyId))
            held.add(connection.keyId);
    }
    const input = { rules, catalogue, held, requested: call.requested, usage, rank };
    let resolution = resolveApp({ ...input, needs: call.needs });
    // Thinking is asked for by many clients on every call: prefer a model that
    // has it, never refuse the call for want of one.
    if (!resolution.ok && resolution.refusal.kind === "needs" && call.needs.reasoning)
        resolution = resolveApp({ ...input, needs: { ...call.needs, reasoning: false } });
    if (!resolution.ok) return appRefusalError(resolution.refusal);
    const resolved = await resolveAppModel(userId, access, resolution.candidates, catalogue, call.ask);
    if (typeof resolved === "string") return appRefusalError({ kind: "none_left" });
    return resolved;
}
