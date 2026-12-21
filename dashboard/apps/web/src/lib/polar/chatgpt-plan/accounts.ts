/**
 * How a ChatGPT plan is named as a provider: every stored sign-in is its own
 * account, `chatgpt-plan.<sign-in row id>`, and the bare `chatgpt-plan` is
 * what was stored before accounts had their own. A Claude subscription is
 * named the same way, `claude-subscription.<sign-in row id>`. Pure and client-safe.
 */

export const CHATGPT_PLAN_PROVIDER = "chatgpt-plan";

/** The provider id of one ChatGPT account: `chatgpt-plan.<sign-in row id>`.
 *  The bare `chatgpt-plan` is what was stored before accounts had their own. */
export const planProviderOf = (account: string): string => `${CHATGPT_PLAN_PROVIDER}.${account}`;

/** Whether a provider id is a ChatGPT plan, of one account or the bare legacy one. Pure. */
export const isChatgptPlanProvider = (provider: string): boolean =>
    provider === CHATGPT_PLAN_PROVIDER || provider.startsWith(`${CHATGPT_PLAN_PROVIDER}.`);

/** The sign-in row a plan provider id names, or null for the bare legacy id. Pure. */
export function planAccountOf(provider: string): string | null {
    return provider.startsWith(`${CHATGPT_PLAN_PROVIDER}.`) ? provider.slice(CHATGPT_PLAN_PROVIDER.length + 1) || null : null;
}

export const CLAUDE_PLAN_PROVIDER = "claude-subscription";

/** The provider id of one Claude account: `claude-subscription.<sign-in row id>`.
 *  The bare `claude-subscription` is what was stored before accounts had their own. */
export const claudeProviderOf = (account: string): string => `${CLAUDE_PLAN_PROVIDER}.${account}`;

/** Whether a provider id is a Claude subscription, of one account or the bare legacy one. Pure. */
export const isClaudePlanProvider = (provider: string): boolean =>
    provider === CLAUDE_PLAN_PROVIDER || provider.startsWith(`${CLAUDE_PLAN_PROVIDER}.`);

/** The sign-in row a Claude provider id names, or null for the bare legacy id. Pure. */
export function claudeAccountOf(provider: string): string | null {
    return provider.startsWith(`${CLAUDE_PLAN_PROVIDER}.`) ? provider.slice(CLAUDE_PLAN_PROVIDER.length + 1) || null : null;
}

/** Whether a provider id is a plan of either vendor, of one account or bare. Pure. */
export const isPlanProvider = (provider: string): boolean => isChatgptPlanProvider(provider) || isClaudePlanProvider(provider);

/** The sign-in row any plan provider id names, or null for a bare legacy id. Pure. */
export const accountOfPlanProvider = (provider: string): string | null => planAccountOf(provider) ?? claudeAccountOf(provider);

/**
 * The provider a stored choice means now. An id with no account (stored
 * before accounts had their own models) is the first account whose list has
 * that model; any other id is unchanged. Pure.
 */
export function planProviderFor(
    catalogue: readonly { provider: string; models: readonly { model: string }[] }[],
    provider: string,
    model: string
): string {
    if (provider !== CHATGPT_PLAN_PROVIDER && provider !== CLAUDE_PLAN_PROVIDER) return provider;
    const owner = catalogue.find(
        (entry) =>
            accountOfPlanProvider(entry.provider) !== null &&
            entry.provider.startsWith(`${provider}.`) &&
            entry.models.some((option) => option.model === model)
    );
    return owner?.provider ?? provider;
}
