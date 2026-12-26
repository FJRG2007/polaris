/**
 * An account that answered that it cannot pay: a subscription workspace out of
 * credits, a spent quota or spend cap. It is cooled like a rate limit, until
 * the reset the provider names, else 1 hour doubling per repeat up to 24, and
 * the first answered turn clears it.
 *
 * The repeats are kept in memory, as the rate limit's are
 * (`account-rotation.ts`): a restart only forgets the doubling.
 */

/** `UserModelKey.coolingReason` of such an account. Not `credit`, which the
 *  router writes on an API key and still asks for free models. */
export const OUT_OF_CREDITS_REASON = "spent";

export const OUT_OF_CREDITS_BASE_MS = 60 * 60 * 1000;
export const OUT_OF_CREDITS_MOST_MS = 24 * OUT_OF_CREDITS_BASE_MS;

const LEVELS_MOST = 1024;
const levels = new Map<string, { level: number; until: number }>();

/** Until when the account stays out. A second failure of the same cool-down
 *  (two sessions at once) does not double it. */
export function outOfCreditsUntil(accountId: string, resetAt: number | null, now = Date.now()): number {
    if (resetAt && resetAt > now) return resetAt;
    const previous = levels.get(accountId);
    if (previous && previous.until > now) return previous.until;
    const level = previous ? previous.level + 1 : 0;
    const until = now + Math.min(OUT_OF_CREDITS_MOST_MS, OUT_OF_CREDITS_BASE_MS * 2 ** level);
    levels.delete(accountId);
    levels.set(accountId, { level, until });
    if (levels.size > LEVELS_MOST) levels.delete(levels.keys().next().value!);
    return until;
}

/** The account answered, or was put back by hand: the doubling starts over. */
export function forgetOutOfCredits(accountId: string): void {
    levels.delete(accountId);
}
