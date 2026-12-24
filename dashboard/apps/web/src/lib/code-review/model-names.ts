/**
 * A repository's stored model in words: the model's name and, for one served on
 * a plan, the account it spends - named as the model picker names them.
 *
 * Server-only.
 */

import { chatgptPlanListing } from "@/lib/agents/plan-models";
import { catalogFacts } from "@/lib/agents/repo-model-service";
import { planAccounts } from "@/lib/agents/chatgpt-plan-credential";
import { claudeAccounts } from "@/lib/polar/claude-subscription/accounts";
import { compatModelOf, isAutomaticRepoModel } from "@/lib/agents/repo-model";
import {
    claudeAccountOf,
    isChatgptPlanProvider,
    isClaudePlanProvider,
    planAccountOf
} from "@/lib/polar/chatgpt-plan/accounts";

/** A slug this instance serves, apart. Null for any other. */
function served(slug: string): { provider: string; model: string; catalog: string | null } | null {
    const compat = compatModelOf(slug);
    if (!compat) return null;
    const cut = compat.indexOf("/");
    const provider = compat.slice(0, cut);
    const model = compat.slice(cut + 1);
    const vendor = isChatgptPlanProvider(provider)
        ? "openai"
        : isClaudePlanProvider(provider)
          ? "anthropic"
          : null;
    return { provider, model, catalog: vendor ? `${vendor}/${model}` : null };
}

/** Names for the stored models given, keyed by the stored slug. */
export async function repoModelNames(
    userId: string,
    slugs: readonly string[]
): Promise<Record<string, string>> {
    const wanted = [...new Set(slugs.filter((slug) => !isAutomaticRepoModel(slug)))];
    const parts = wanted.map((slug) => ({ slug, served: served(slug) }));
    const plans = parts.flatMap((part) => (part.served?.catalog ? [part.served.provider] : []));
    const [facts, chatgpt, claude] = await Promise.all([
        catalogFacts(parts.map((part) => part.served?.catalog ?? part.slug)),
        plans.some(isChatgptPlanProvider) ? planAccounts(userId).catch(() => []) : [],
        plans.some(isClaudePlanProvider) ? claudeAccounts(userId).catch(() => []) : []
    ]);
    const names: Record<string, string> = {};
    for (const { slug, served: plan } of parts) {
        if (!plan) {
            names[slug] = facts.names[slug] ?? slug;
            continue;
        }
        let name = plan.catalog ? facts.names[plan.catalog] : undefined;
        let account: string | undefined;
        if (isChatgptPlanProvider(plan.provider)) {
            const id = planAccountOf(plan.provider);
            account = chatgpt.find((entry) => !id || entry.id === id)?.label ?? "ChatGPT";
            if (!name) {
                // The picker's own list, which is cached.
                const listing = await chatgptPlanListing(
                    userId,
                    undefined,
                    undefined,
                    id ?? undefined
                ).catch(() => null);
                name = listing?.models.find((entry) => entry.id === plan.model)?.name;
            }
        } else if (isClaudePlanProvider(plan.provider)) {
            const id = claudeAccountOf(plan.provider);
            account = claude.find((entry) => !id || entry.id === id)?.label ?? "Claude";
        }
        names[slug] = account ? `${name ?? plan.model} - ${account}` : (name ?? plan.model);
    }
    return names;
}
