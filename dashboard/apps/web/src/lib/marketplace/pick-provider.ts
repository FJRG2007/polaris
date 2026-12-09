/**
 * Which Polaris provider serves a marketplace model, and under which id. A
 * model nobody here can call (a Hugging Face repository, a provider Polar has
 * no way to reach) maps to null and is never offered to the chat picker.
 * Pure: the caller says which providers take a model id as typed.
 */

export interface PickTarget {
    provider: string;
    model: string;
}

export interface PickEntry {
    id: string;
    source: string;
    modelId: string;
}

export interface PickProviders {
    /** The Polaris slug whose catalog prefix is this models.dev provider, if any. */
    slugForPrefix: (prefix: string) => string | null;
    /** Whether the provider is called with a model id as typed. */
    takesTypedModels: (slug: string) => boolean;
}

export function pickTarget(entry: PickEntry, providers: PickProviders): PickTarget | null {
    let slug: string | null = null;
    if (entry.source === "openrouter") {
        slug = "openrouter";
    } else if (entry.source === "models.dev") {
        const prefix = entry.id.slice("models.dev:".length).split("/")[0] ?? "";
        slug = prefix ? providers.slugForPrefix(prefix) ?? (providers.takesTypedModels(prefix) ? prefix : null) : null;
    }
    if (!slug || !providers.takesTypedModels(slug) || !entry.modelId) return null;
    return { provider: slug, model: entry.modelId };
}
