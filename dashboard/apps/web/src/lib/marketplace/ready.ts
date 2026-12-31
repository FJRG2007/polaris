/**
 * The catalog rows a person can use right now: the ones served by a provider
 * they hold a key or an account for, one the deployment shares with them, or a
 * keyless one that is switched on. Asked of the database, so a page of "Ready
 * to use" is a full page and its count is the real one.
 *
 * Must agree with `pickTarget`, which reads one row's provider by the same
 * rules.
 *
 * Pure.
 */

import type { Prisma } from "@polaris/db";
import { NOTHING } from "@/lib/marketplace/search";
import type { PickProviders } from "@/lib/marketplace/pick-provider";

export interface ReadyProviders extends PickProviders {
    /** The models.dev prefix a provider's catalog is under, when it is not its slug. */
    prefixForSlug: (slug: string) => string | null;
}

/** The rows the providers held serve. Nothing held is no row, never every row. */
export function readyWhere(
    held: Iterable<string>,
    providers: ReadyProviders
): Prisma.ModelMarketEntryWhereInput {
    const served: Prisma.ModelMarketEntryWhereInput[] = [];
    for (const slug of new Set(held)) {
        if (!providers.takesTypedModels(slug)) continue;
        if (slug === "openrouter") served.push({ source: "openrouter" });
        const prefix = providers.prefixForSlug(slug);
        // Its own slug is its prefix only while no other provider claims it.
        const claimed = providers.slugForPrefix(slug);
        const prefixes = new Set<string>();
        if (prefix) prefixes.add(prefix);
        if (claimed === null || claimed === slug) prefixes.add(slug);
        for (const one of prefixes)
            served.push({ source: "models.dev", id: { startsWith: `models.dev:${one}/` } });
    }
    return served.length === 0 ? NOTHING : { modelId: { not: "" }, OR: served };
}
