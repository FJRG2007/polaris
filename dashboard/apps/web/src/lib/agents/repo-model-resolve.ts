/**
 * What Automatic means when a run starts.
 *
 * Kept apart from the picker's service so the dispatch path loads nothing it
 * does not run: the key store is read only for a repository left on Automatic.
 */

import { isAutomaticRepoModel } from "@/lib/agents/repo-model";

/**
 * The model a run starts on. Automatic is the first model of a provider the
 * owner has a key for, read when the run starts so a key connected later is
 * used from the next run on. Empty when nothing is connected, which the
 * caller reports in its own words.
 */
export async function resolveRepoModel(ownerId: string, model: string): Promise<string> {
    if (!isAutomaticRepoModel(model)) return model;
    const [{ providersFor }, { firstModelOf }] = await Promise.all([
        import("@/lib/agents/model-keys"),
        import("@/lib/agents/model-default")
    ]);
    return firstModelOf(await providersFor(ownerId));
}
