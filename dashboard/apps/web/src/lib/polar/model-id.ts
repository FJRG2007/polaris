/**
 * A model id pasted into a picker's search: the bare `model`, `provider/model`,
 * or the `polaris/<provider>/<model>` a repository stores. Search by name finds
 * none of the qualified ones, so every picker asks here first. Exact matches
 * only - a picker never offers a model it does not list. Pure and client-safe.
 */

import { compatModelOf } from "@/lib/agents/repo-model";

/** The id in what was typed, without the spaces, quotes and trailing comma a
 *  copy from a settings file brings along. */
export function cleanModelId(typed: string): string {
    return typed
        .trim()
        .replace(/,$/, "")
        .replace(/^["'`]+|["'`]+$/g, "")
        .trim();
}

/**
 * Whether what was typed is an id of this model. `stored` are other ids the
 * caller knows it by (a catalog slug, what a repository saves for it).
 */
export function isModelId(
    typed: string,
    provider: string,
    model: string,
    stored: readonly string[] = []
): boolean {
    const id = cleanModelId(typed);
    if (!id || !model) return false;
    const ids = [model, `${provider}/${model}`, ...stored];
    const served = compatModelOf(id);
    return ids.includes(id) || (served !== null && ids.includes(served));
}
