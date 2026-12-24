/**
 * The providers a run can be given a key for.
 *
 * The catalog only: which providers exist, what the agent CLIs read each one's
 * key from, and which model slugs each one serves. Who holds a key for them, and
 * whose is spent when both an account and the deployment do, is `model-keys.ts`.
 *
 * The environment variable names are the providers' own, because that is what the
 * agent CLIs read. A gateway (an OpenAI-compatible endpoint in front of several
 * providers) is expressed the same way, as a base URL plus a key, which is how a
 * run reuses an existing agent subscription instead of a raw provider key.
 */

import { SPEECH_PROVIDER_SEEDS } from "@/lib/integrations/speech-providers";
import { catalogProviders, catalogRevision } from "@/lib/integrations/provider-catalog-snapshot";
import { isRunnable } from "@/lib/integrations/provider-record";

/** One provider Polaris can hand a run. */
export interface ModelProvider {
    /** Integration row this reads. */
    readonly slug: string;
    /** Shown wherever a run says which credential it used. */
    readonly name: string;
    /** The environment variable the agent CLIs read the key from. */
    readonly envVar: string;
    /** The `provider/` prefix of every model slug this credential can serve. */
    readonly modelPrefix: string;
}

/** The providers written out here, which the catalog store does not carry. */
const BUILTIN_PROVIDERS: readonly ModelProvider[] = [
    { slug: "anthropic", name: "Anthropic", envVar: "ANTHROPIC_API_KEY", modelPrefix: "anthropic" },
    { slug: "openai", name: "OpenAI", envVar: "OPENAI_API_KEY", modelPrefix: "openai" },
    { slug: "google-ai", name: "Google AI", envVar: "GEMINI_API_KEY", modelPrefix: "google" },
    { slug: "xai", name: "xAI", envVar: "XAI_API_KEY", modelPrefix: "xai" },
    { slug: "deepseek", name: "DeepSeek", envVar: "DEEPSEEK_API_KEY", modelPrefix: "deepseek" },
    {
        slug: "moonshot",
        name: "Moonshot AI",
        envVar: "MOONSHOT_API_KEY",
        modelPrefix: "moonshotai"
    },
    { slug: "groq", name: "Groq", envVar: "GROQ_API_KEY", modelPrefix: "groq" },
    { slug: "cerebras", name: "Cerebras", envVar: "CEREBRAS_API_KEY", modelPrefix: "cerebras" },
    {
        slug: "openrouter",
        name: "OpenRouter",
        envVar: "OPENROUTER_API_KEY",
        modelPrefix: "openrouter"
    }
];

let derived: { revision: number; list: readonly ModelProvider[] } | null = null;

/**
 * Every provider a run can be handed a key for: the nine above, then the
 * catalog (`provider-catalog.ts`: the seed table, the public index and the
 * providers an operator added), then the speech-to-text keys.
 *
 * The catalog's slugs are their ids in the public model index, so the prefix
 * and the slug are the same word and cannot drift apart. A provider outside the
 * index is addressed by its endpoint, and its slug is still the prefix of the
 * model slugs Polaris hands out for it.
 */
export function modelProviders(): readonly ModelProvider[] {
    const revision = catalogRevision();
    if (derived?.revision === revision) return derived.list;
    const list: ModelProvider[] = [
        ...BUILTIN_PROVIDERS,
        // A removed provider is handed to no run and takes no new key; its
        // stored keys stay readable on the keys screen, which says why.
        ...catalogProviders()
            .filter((row) => isRunnable(row.status))
            .map((row) => ({
                slug: row.slug,
                name: row.name,
                envVar: row.envVar,
                modelPrefix: row.slug
            })),
        // Speech-to-text keys (`speech-providers.ts`): stored and handed over the
        // same way, though no model slug is ever prefixed with them.
        ...SPEECH_PROVIDER_SEEDS.map((seed) => ({
            slug: seed.slug,
            name: seed.name,
            envVar: seed.envVar,
            modelPrefix: seed.slug
        }))
    ];
    derived = { revision, list };
    return list;
}

/**
 * The gateway integration.
 *
 * Kept apart from the list above because it is not a provider: it is an
 * OpenAI-compatible endpoint that fronts whatever the operator already pays for.
 * A run pointed at it sends its requests there instead of to a provider, which is
 * why it contributes a base URL as well as a key.
 */
export const GATEWAY_SLUG = "enigma";

/**
 * The header an Anthropic key that is not tied to one workspace names its
 * workspace in. Without it such a key is answered 400 on every request.
 * https://platform.claude.com/docs/en/manage-claude/authentication#select-a-workspace
 */
export const ANTHROPIC_WORKSPACE_HEADER = "anthropic-workspace-id";

/** Where Claude Code reads extra request headers from, one `Name: Value` per
 *  line. https://code.claude.com/docs/en/env-vars */
export const ANTHROPIC_HEADERS_ENV = "ANTHROPIC_CUSTOM_HEADERS";

/** The headers that carry a workspace, or none when there is no workspace. */
export function anthropicWorkspaceHeaders(
    workspaceId: string | null | undefined
): Record<string, string> {
    return workspaceId ? { [ANTHROPIC_WORKSPACE_HEADER]: workspaceId } : {};
}

/** Which provider a model slug needs a key for, or null when nothing here serves
 *  it (a raw specifier, or a provider Polaris does not carry a credential for). */
export function providerForModel(model: string): ModelProvider | null {
    const prefix = model.split("/")[0]?.toLowerCase() ?? "";
    return modelProviders().find((provider) => provider.modelPrefix === prefix) ?? null;
}
