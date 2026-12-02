/**
 * Whether a call has nowhere to go because every key it may spend is past a
 * cap its owner set, and when the first of them comes back - so the
 * compatible API can answer `429 quota_exceeded` with a Retry-After a coding
 * tool can wait on, instead of a provider error that reads like an outage.
 *
 * The plan (`plan.ts`) already leaves out every spent key, and keeps the first
 * one as a step that refuses at once when nothing else is left; that is what
 * is read here. A call with a stand-in still has somewhere to go and is not
 * refused.
 *
 * Server-only.
 */

import type { KeyLimits } from "@/lib/agents/key-limits";
import { compatError, type CompatError } from "@/lib/polar/compat/errors";
import { keySpend, quotaRetryAfterSeconds } from "@/lib/polar/router/limits";

interface Planned {
    spent?: boolean;
    keyId?: string;
    limits?: KeyLimits;
}

/** The longest Retry-After answered: a month cap can be weeks away, and a
 *  client is better told to look again in a day. */
export const QUOTA_RETRY_MOST_S = 86_400;

/**
 * Seconds until a key of a fully spent plan has an allowance again, or null
 * when the plan still has a key to try. Reads the spend the router just read
 * (cached), never more than the plan's keys.
 */
export async function quotaRetryAfter(
    plan: { steps: readonly Planned[] } | undefined,
    standIns: readonly unknown[] | undefined,
    now = new Date()
): Promise<number | null> {
    if (!plan || plan.steps.length === 0 || (standIns?.length ?? 0) > 0) return null;
    if (!plan.steps.every((step) => step.spent)) return null;
    const keyed = plan.steps.filter((step): step is Planned & { keyId: string; limits: KeyLimits } =>
        Boolean(step.keyId && step.limits)
    );
    if (keyed.length === 0) return null;
    const spend = await keySpend(keyed.map((step) => step.keyId), now).catch(() => null);
    if (!spend) return 60;
    const seconds = quotaRetryAfterSeconds(
        keyed.map((step) => ({ limits: step.limits, spend: spend.get(step.keyId) })),
        now
    );
    return seconds === null ? 60 : Math.min(seconds, QUOTA_RETRY_MOST_S);
}

/** The refusal for it, on either wire: 429, `quota_exceeded`, Retry-After. */
export function quotaError(retryAfter: number): CompatError {
    return {
        ...compatError(
            "rate_limit_error",
            "Every key this model can use has reached a limit set on it in Polaris. Try again once the limit resets, or raise it in Polar's settings.",
            retryAfter
        ),
        code: "quota_exceeded",
        status: 429
    };
}
