/**
 * How a ChatGPT plan is named as a provider: every stored sign-in is its own
 * account, `chatgpt-plan.<sign-in row id>`, and the bare `chatgpt-plan` is
 * what was stored before accounts had their own. Pure and client-safe.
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
    if (provider !== CHATGPT_PLAN_PROVIDER) return provider;
    const owner = catalogue.find(
        (entry) => planAccountOf(entry.provider) !== null && entry.models.some((option) => option.model === model)
    );
    return owner?.provider ?? provider;
}
