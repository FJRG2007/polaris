/**
 * The marketplace models that apply to one person, for Polar's model picker:
 * the ones they added for themselves, the ones added for an organization they
 * belong to, and the ones added for the whole deployment. Read-only and light,
 * so the picker's own module can ask it.
 *
 * Server-only.
 */

import { prisma } from "@polaris/db";
import { memberOrgIds } from "@/lib/orgs/org-service";
import { ownerKeysFor } from "@/lib/marketplace/pick-scope";

/** More than anybody lists by hand; a bound, not a feature. */
const MOST_PICKS = 500;

export interface AppliedPick {
    provider: string;
    model: string;
    name: string;
}

export async function picksFor(userId: string): Promise<AppliedPick[]> {
    const keys = ownerKeysFor(userId, await memberOrgIds(userId));
    return prisma.modelMarketPick.findMany({
        where: { ownerKey: { in: keys } },
        orderBy: { createdAt: "asc" },
        select: { provider: true, model: true, name: true },
        take: MOST_PICKS
    });
}

/** Adds each applicable pick to its provider's list, when the person has a key
 *  for that provider and the model is not already listed. A failed read leaves
 *  the picker as it was. */
export async function withPicks<
    P extends { provider: string; models: { model: string }[] }
>(userId: string, options: P[], make: (provider: P, pick: AppliedPick) => P["models"][number]): Promise<P[]> {
    if (options.length === 0) return options;
    const picks = await picksFor(userId).catch(() => []);
    if (picks.length === 0) return options;
    return options.map(option => {
        const extra = picks.filter(
            pick => pick.provider === option.provider && !option.models.some(entry => entry.model === pick.model)
        );
        if (extra.length === 0) return option;
        const seen = new Set<string>();
        const added = extra.filter(pick => (seen.has(pick.model) ? false : (seen.add(pick.model), true)));
        return { ...option, models: [...option.models, ...added.map(pick => make(option, pick))] };
    });
}
