/**
 * An app's own ceilings shorter than a month, checked on every route before a
 * provider is called. The monthly ones are the profile's columns (`call.ts`).
 *
 * Server-only.
 */

import { prisma } from "@polaris/db";
import { warnNearLimit } from "@/lib/polar/gateway/app-warnings";
import { rateLimit } from "@/lib/rate-limit-service";
import type { AppRules } from "@/lib/polar/gateway/app-rules";
import { compatError, type CompatError } from "@/lib/polar/compat/errors";

const DAY_LIMIT = "This app has reached its limit for today. It resets at midnight UTC.";
const MINUTE_LIMIT = "This app has reached its limit per minute. Try again shortly.";

export function dayStart(now: Date): Date {
    return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
}

/** The app's own ceilings shorter than a month; the monthly ones are the
 *  profile's columns (`gatewayAdmission`). */
export async function appAdmission(
    profileId: string,
    rules: AppRules,
    now = new Date(),
    /** Given, its owner hears once when a daily limit is near. */
    owner?: { userId: string; name: string }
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
    if (owner && !spent)
        warnNearLimit({ ...owner, id: profileId }, "day", [
            [day._count._all, rules.dayRequests],
            [tokens, rules.dayTokens],
            [day._sum.costUsd ?? 0, rules.dayUsd]
        ], now);
    return spent ? compatError("rate_limit_error", DAY_LIMIT) : null;
}
