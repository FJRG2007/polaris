/**
 * Which models Polar can talk to for one person, and the AI SDK model for a
 * choice.
 *
 * The keys are the ones the rest of Polaris already holds (`model-keys.ts`):
 * the person's own first, then the deployment's when an administrator shares
 * them. The models are the catalog's (`model-catalog.ts`), so nothing here
 * names a model id of its own; the gateway serves the one model its owner
 * configured.
 *
 * Built around a `kind` so image, video and speech models can join as one more
 * factory each without changing what a message carries.
 *
 * Server-only.
 */

import { companyPayer, limitStates, reached } from "@/lib/polar/company/limits";
import { UNRESTRICTED, allowsModel, capEffort, capRouteReasoning, type Policy } from "@/lib/polar/company/rules";
import * as core from "@polaris/core";
import { withPicks } from "@/lib/marketplace/picks-read";
import { keptKeyListedModels, keyListedModels, type KeyListedModel } from "@/lib/polar/key-models";
import { copilotModel, gitlabModel, loginListsModel } from "@/lib/polar/login-models";
import { copilotModelsFor, type CopilotModel } from "@/lib/polar/copilot-models";
import { statelessResponses } from "@/lib/polar/cloud-gateways";
import { cloudLanguageModel, cloudListsModel } from "@/lib/polar/cloud-models";
import { bedrockListFor } from "@/lib/polar/bedrock-list";
import { azureDeploymentsFor } from "@/lib/polar/azure-list";
import {
    baseModelId,
    choicesFromCatalog,
    choicesFromIndex,
    type BedrockChoice
} from "@/lib/polar/bedrock-picker";
import { isCloudProvider, readCloudSecret } from "@/lib/agents/cloud-credentials";
import { wrapLanguageModel, type LanguageModel } from "ai";
import { pickedStandsIn } from "@/lib/polar/turn-fallback";
import { nextTurn } from "@/lib/polar/router/distribution";
import { MODEL_GROUP_PROVIDER, groupCapReached, rotated } from "@/lib/polar/groups/shared";
import { findModelGroup, groupSpend, withModelGroups } from "@/lib/polar/groups/store";
import { createGoogle } from "@ai-sdk/google";
import { createOpenAI } from "@ai-sdk/openai";
import { createAnthropic } from "@ai-sdk/anthropic";
import { createOpenAICompatible } from "@ai-sdk/openai-compatible";
import { providerRequestFetch } from "@/lib/polar/quality/provider-request";
import { createMistral } from "@ai-sdk/mistral";
import { keyedFetch } from "@/lib/integrations/key-header";
import { endpointForKey, PROVIDER_ENDPOINTS } from "@/lib/polar/provider-endpoints";
import { configuredFetch } from "@/lib/safe-fetch";
import { catalogEndpoint, catalogProvider } from "@/lib/integrations/provider-catalog-snapshot";
import { polarRouting } from "@/lib/polar/router/store";
import {
    STEPS_MOST,
    breadthFirst,
    planSteps,
    plannedStep,
    routedModel,
    type PlanEntry,
    type PlannedStep,
    type RoutedModel
} from "@/lib/polar/router/plan";
import { TRANSIENT_KINDS } from "@/lib/polar/router/chain";
import { activeProfileOf, type RouteTarget } from "@/lib/polar/routing";
import type { RouteContext } from "@/lib/polar/router/plan";
import { hydrateRouteStats } from "@/lib/polar/router/stats";
import {
    fitsNeeds,
    needsRefusal,
    NO_NEEDS,
    surestFor,
    type CallNeeds
} from "@/lib/polar/router/capabilities";
import {
    conversationModels,
    orderForRoute,
    routeRequestFor,
    type RouteAsk,
    type RouteRequest
} from "@/lib/polar/router/profile-route";
import type { StickyModel } from "@/lib/polar/router/sticky";
import { modelProviderName } from "@/lib/agents/model-key-providers";
import {
    isAutomatic,
    ZEN_FREE_SLUG,
    type Intelligence,
    type ModelChoice,
    type Payer
} from "@/lib/polar/shared";
import { zenBaseUrl, zenFreeModels, zenProviderOption } from "@/lib/polar/zen-free";
import { zenLastStep } from "@/lib/polar/zen-stand-in";
import { prisma } from "@polaris/db";
import { hydrateCooldowns, persistCooldown } from "@/lib/polar/cooldown-store";
import {
    autoRoute,
    automaticCandidates,
    currentModels,
    failingProviders,
    garbledModels,
    noteModelGone,
    noteNoCredit,
    noteProviderFailure,
    PLAIN_TURN,
    shareCooldownsWith,
    unpaidProviders,
    unusableModels,
    type AutoRoute,
    type TurnSignals
} from "@/lib/polar/automatic";
import {
    GATEWAY_SLUG,
    modelProviders,
    anthropicWorkspaceHeaders
} from "@/lib/agents/agent-providers";
import {
    getCatalogModel,
    ensureModelCatalog,
    latestCatalogModels,
    listCatalogModels,
    type CatalogModel
} from "@/lib/agents/model-catalog";
import type { ChatCredential } from "@/lib/agents/model-keys";
import { providerWindows, WINDOW_PROVIDERS } from "@/lib/polar/provider-windows";
import { creditMiddleware, freeVariantOf, isFreeModel } from "@/lib/polar/credit";
import {
    polarAccessFor,
    polarCredentialFor,
    polarCredentialsFor,
    polarKeySources,
    zenFreeAllowed,
    type PolarAccess
} from "@/lib/polar/access";
import { polarLimitReached } from "@/lib/polar/usage";
import { openRouterCannotPay, openRouterFreeModels } from "@/lib/polar/openrouter-free";
import { TRIED_MOST, type FailureKind } from "@/lib/polar/provider-failure";
import { CLAUDE_SUBSCRIPTION_PROVIDER } from "@/lib/polar/claude-subscription/turns";
import { subscriptionRouteFor } from "@/lib/polar/claude-subscription/route";
import { subscriptionLanguageModel } from "@/lib/polar/claude-subscription/model";
import { chatgptPlanLanguageModel, chatgptPlanProvider } from "@/lib/polar/chatgpt-plan/model";
import {
    claudeAccountOf,
    claudeProviderOf,
    isChatgptPlanProvider,
    isClaudePlanProvider,
    planAccountOf,
    planProviderFor
} from "@/lib/polar/chatgpt-plan/accounts";
import { claudeAccountsServed, type ClaudeAccount } from "@/lib/polar/claude-subscription/accounts";
import { chatgptPlanAccountListings } from "@/lib/agents/plan-models";
import * as localModels from "@/lib/polar/local-models/catalogue";
import * as serverModels from "@/lib/polar/server-models/rows";

/** How long one call to a person's own model endpoint may run, a streamed answer
 *  included: the guarded fetch bounds the whole exchange. */
const OWN_ENDPOINT_STREAM_MS = 15 * 60 * 1000;

/**
 * Base URLs of the providers that speak the OpenAI chat API, taken from the
 * endpoints Polaris already checks their keys against (`provider-key-check.ts`).
 */
const OPENAI_COMPATIBLE_BASES: Readonly<Record<string, string>> = {
    xai: "https://api.x.ai/v1",
    deepseek: "https://api.deepseek.com",
    moonshot: "https://api.moonshot.ai/v1",
    groq: "https://api.groq.com/openai/v1",
    cerebras: "https://api.cerebras.ai/v1",
    openrouter: "https://openrouter.ai/api/v1"
};

/** Whether Polar has a way to call this provider at all. */
export function polarServesProvider(slug: string): boolean {
    return (
        slug === "anthropic" ||
        slug === "openai" ||
        slug === "google-ai" ||
        slug === GATEWAY_SLUG ||
        slug === ZEN_FREE_SLUG ||
        slug === "github-copilot" ||
        slug === "gitlab" ||
        isCloudProvider(slug) ||
        slug in OPENAI_COMPATIBLE_BASES ||
        slug in PROVIDER_ENDPOINTS ||
        catalogEndpoint(slug) !== null
    );
}

/**
 * Whether a provider is called with whatever model id it is handed: its own
 * API, or an OpenAI-compatible endpoint, where the id goes on the wire as is
 * and the provider itself answers for it. The subscription, the person's
 * computers, Copilot, GitLab, the clouds, Azure and the gateway keep to the
 * models they list - an id they were never offered has nowhere to go.
 */
export function takesTypedModels(slug: string): boolean {
    return (
        slug === "anthropic" ||
        slug === "openai" ||
        slug === "google-ai" ||
        slug in OPENAI_COMPATIBLE_BASES ||
        slug in PROVIDER_ENDPOINTS ||
        catalogEndpoint(slug) !== null
    );
}

/** One model as the picker lists it. */
export interface PolarModelOption {
    provider: string;
    providerName: string;
    model: string;
    name: string;
    reasoning: boolean;
    attachment: boolean;
    /** The most thinking the company rules let this person ask of it. */
    maxEffort?: Intelligence;
    contextTokens: number;
    /** The longest answer the catalog says the model writes; 0 or absent
     *  when unknown. */
    outputTokens?: number;
    /** The window the provider's own API reports, when it reports one; it
     *  wins over the catalog's `contextTokens` (`provider-windows.ts`). */
    providerContextTokens: number | null;
    /** Price per million input tokens, when the catalog knows it. */
    costInput: number | null;
    /** Price per million output tokens, when the catalog knows it. */
    costOutput: number | null;
    /** What it reads, from the catalog ("image", "pdf", ...); empty when unknown. */
    inputs: string[];
    releaseDate: string | null;
    /** Not in the catalog - a deployment, a gateway's or a typed model - so
     *  nothing above is known of it, only assumed. */
    unlisted?: true;
}

/** One provider as the picker lists it, with who would pay. */
export interface PolarProviderOption {
    provider: string;
    name: string;
    payers: Payer[];
    models: PolarModelOption[];
    /** A line the picker shows under the provider's name. */
    note?: string;
    /** Whether a model id typed by hand is sent to it as is
     *  (`takesTypedModels`), so the picker may offer one it does not list. */
    typedModels?: boolean;
    /** Amazon Bedrock: the account's own model list could not be read with
     *  this key, so the picker shows the index's list (`bedrock-picker.ts`). */
    listUnreadable?: boolean;
}

/** The models Claude Code takes by alias on a subscription (Claude Code's
 *  model configuration), and the standard Claude context window. */
const SUBSCRIPTION_MODELS: readonly { model: string; name: string }[] = [
    { model: "opus", name: "Claude Opus" },
    { model: "sonnet", name: "Claude Sonnet" },
    { model: "haiku", name: "Claude Haiku" }
];
const SUBSCRIPTION_CONTEXT_TOKENS = 200_000;

/** The subscription as a provider in the picker. `name` and `note` are the
 *  reader's words, when the caller has them. With `account`, one of the
 *  person's Claude sign-ins: its own group, named for it. Pure. */
export function subscriptionProvider(
    name = "Claude",
    note?: string,
    account?: { readonly id: string; readonly label: string }
): PolarProviderOption {
    const provider = account ? claudeProviderOf(account.id) : CLAUDE_SUBSCRIPTION_PROVIDER;
    return {
        provider,
        name: account?.label ?? name,
        payers: ["own"],
        models: SUBSCRIPTION_MODELS.map((entry) => ({
            provider,
            providerName: account?.label ?? "Claude",
            model: entry.model,
            name: entry.name,
            reasoning: true,
            attachment: false,
            contextTokens: SUBSCRIPTION_CONTEXT_TOKENS,
            providerContextTokens: null,
            costInput: null,
            costOutput: null,
            inputs: [],
            releaseDate: null
        })),
        ...(note ? { note } : {})
    };
}

/** `options` and, while it can run somewhere, Claude on their own
 *  subscription: on one of their computers, or on the server with the
 *  subscription they linked for Polar Code (`claude-subscription/route.ts`).
 *  Never offered to Automatic: it is the person's own plan, picked by hand or
 *  named in their fallbacks. */
export async function withSubscription(
    userId: string,
    options: PolarProviderOption[],
    words?: {
        name: string;
        note: string;
        local?: string;
        servers?: string;
        plan?: string;
        planNote?: string;
        groups?: string;
    },
    access?: Pick<PolarAccess, "use" | "servers" | "company">
): Promise<PolarProviderOption[]> {
    const [route, local, servers, plan, claude] = await Promise.all([
        subscriptionRouteFor(userId).catch(() => ({ kind: "none" }) as const),
        localModels.localModelRunners(userId).catch(() => []),
        // The models on the deployment's own servers this person may use.
        access
            ? import("@/lib/polar/server-models/model-access")
                  .then((gate) => gate.serverEntriesFor(userId, access))
                  .catch(() => [])
            : Promise.resolve([]),
        // The ChatGPT plan's models, read from the plan itself. A plan that
        // cannot be read lists nothing here; the picker's route says why
        // (`sourceProblemsFor`).
        chatgptPlanAccountListings(userId).catch(() => []),
        // The Claude sign-ins a server turn can spend, each its own account.
        claudeAccountsServed(userId).catch((): ClaudeAccount[] => [])
    ]);
    // An account whose token Claude refused is a problem note, not a group.
    const claudeUsable = claude.filter((account) => !account.expired);
    // Claude Code is fetched ahead of the first turn that runs it here.
    if (route.kind === "server" || claudeUsable.length > 0) {
        void import("@/lib/polar/claude-subscription/server-runtime")
            .then((runtime) => runtime.prepareServerSdk())
            .catch(() => undefined);
    }
    const served = localModels.localModelsProvider(local, words?.local ?? "Your computers");
    const onServers = serverModels.serverModelsProvider(servers, words?.servers ?? "Your servers");
    const added = [
        // One group per Claude account; with none to spend on the server, the
        // computer's own sign-in is the one Claude group.
        ...claudeUsable.map((account) => subscriptionProvider(words?.name, words?.note, account)),
        ...(claudeUsable.length === 0 && route.kind === "computer" ? [subscriptionProvider(words?.name, words?.note)] : []),
        // One group per ChatGPT account, each with the models it lists.
        ...plan
            .filter((listing) => listing.models.length > 0)
            .map((listing) => chatgptPlanProvider(listing.account, listing.models, words?.planNote)),
        ...(served ? [served] : []),
        ...(onServers ? [onServers] : [])
    ];
    return [...options, ...companyOptions(added, access?.company)];
}

/** Every model this person can use in Polar, whatever pays for it: their
 *  keys, then the plans and computers and servers they connected, then their
 *  model groups. What the picker, Code's session start and the gateway all
 *  list, from one place. */
export async function polarCatalogue(
    userId: string,
    access?: PolarAccess,
    words?: Parameters<typeof withSubscription>[2],
    options: { waitForWindows?: boolean } = {}
): Promise<PolarProviderOption[]> {
    const granted = access ?? (await polarAccessFor(userId));
    const keyed = await polarModelOptions(userId, granted, options);
    return withModelGroups(userId, await withSubscription(userId, keyed, words, granted), words?.groups);
}

/**
 * `options` and the models on the deployment's model servers this person may
 * use (`server-models/model-access.ts`): what the gateway (`/v1`) lists and routes to, so a
 * server model is named there like any other (`server-models/<id>`).
 */
export async function withServerModels(
    userId: string,
    options: PolarProviderOption[],
    access: Pick<PolarAccess, "use" | "servers" | "company">,
    name = "Your servers"
): Promise<PolarProviderOption[]> {
    if (options.some((entry) => entry.provider === serverModels.SERVER_MODELS_PROVIDER))
        return options;
    const entries = await import("@/lib/polar/server-models/model-access")
        .then((gate) => gate.serverEntriesFor(userId, access))
        .catch(() => []);
    const provider = serverModels.serverModelsProvider(entries, name);
    return provider ? [...options, ...companyOptions([provider], access.company)] : options;
}

/**
 * The subscription's model for an Anthropic one - `claude-sonnet-4-5` is
 * Sonnet - when the catalog carries the subscription (`withSubscription`),
 * else null. Pure.
 */
export function subscriptionModelFor(
    model: string,
    catalogue: readonly PolarProviderOption[]
): PolarModelOption | null {
    const family = /opus|sonnet|haiku/i.exec(model)?.[0]?.toLowerCase();
    if (!family) return null;
    // The first Claude account by priority (or the computer's own sign-in).
    const served = catalogue.find((entry) => isClaudePlanProvider(entry.provider));
    return served?.models.find((entry) => entry.model === family) ?? null;
}

/** Whether a provider is answered by the person's own computer, with no key. */
export function onComputer(provider: string): boolean {
    return (
        isClaudePlanProvider(provider) ||
        isChatgptPlanProvider(provider) ||
        provider === localModels.LOCAL_MODELS_PROVIDER ||
        // Not a computer, but the same: no key, the deployment's own server answers.
        provider === serverModels.SERVER_MODELS_PROVIDER
    );
}

/** The stand-in credential the subscription is planned on: nothing is spent
 *  from any key, the person's computer answers. */
const SUBSCRIPTION_CREDENTIAL: ChatCredential = {
    provider: CLAUDE_SUBSCRIPTION_PROVIDER,
    source: "own",
    secret: "",
    baseUrl: null,
    gatewayModel: null
};

/**
 * The providers and models this person can use now: only providers with a
 * usable key, only models the catalog carries for them. `waitForWindows`
 * reads a provider's windows now when none are remembered yet (the picker);
 * otherwise the remembered ones are used and refreshed in the background.
 */
export async function polarModelOptions(
    userId: string,
    access?: PolarAccess,
    { waitForWindows = false }: { waitForWindows?: boolean } = {}
): Promise<PolarProviderOption[]> {
    const granted = access ?? (await polarAccessFor(userId));
    const keyed = await keyedModelOptions(userId, granted, waitForWindows);
    // The marketplace models added for this person, their organizations or the
    // whole deployment, on the providers they have a key for.
    const picked = await withPicks(userId, keyed, (provider, pick) => ({
        ...gatewayOption(provider.provider, provider.name, pick.model),
        name: pick.name
    }));
    const options = companyOptions(picked, granted.company);
    // Nobody with a key of their own is sent to the free tier unasked: it may
    // keep prompts, so it is the default only when nothing else would answer.
    if (options.length > 0 || !(await zenFreeAllowed(granted))) return options;
    const free = await zenFreeModels();
    return free.length > 0 ? companyOptions([zenProviderOption(free)], granted.company) : [];
}

/**
 * What the company rules leave of a list: only the models allowed, each
 * carrying the most thinking it may be asked for. A model named by a rule that
 * the list does not carry (one the company trained, behind its own endpoint)
 * is added where the provider takes an id as typed.
 */
export function companyOptions(
    options: PolarProviderOption[],
    policy: Policy | undefined
): PolarProviderOption[] {
    if (!policy || (policy.providers === null && policy.maxEffort === null)) return options;
    return options.flatMap((provider) => {
        const named = policy.providers?.find((rule) => rule.provider === provider.provider)?.models ?? [];
        const missing = provider.typedModels
            ? named.filter((id) => !provider.models.some((model) => model.model === id))
            : [];
        const added = missing.map((id) => gatewayOption(provider.provider, provider.name, id));
        const models = [...provider.models, ...added]
            .filter((model) => allowsModel(policy, provider.provider, model.model))
            .map((model) => (policy.maxEffort ? { ...model, maxEffort: policy.maxEffort } : model));
        return models.length > 0 ? [{ ...provider, models }] : [];
    });
}

/**
 * The last word before a plan is made: every step the company rules do not
 * allow is dropped, and every company key whose spending limit is reached.
 * Whatever built the step (a pick, a fallback list, a stand-in, the free
 * models), it passes through here.
 */
async function companyEntries(
    userId: string,
    entries: PlanEntry[],
    access: PolarAccess
): Promise<PlanEntry[] | "spend_limit" | "model_not_allowed"> {
    const policy = access.company ?? UNRESTRICTED;
    const allowed = entries.filter((entry) => allowsModel(policy, entry.option.provider, entry.option.model));
    if (allowed.length === 0) return entries.length > 0 ? "model_not_allowed" : entries;
    const states = await limitStates(userId);
    const open = allowed.flatMap((entry) => {
        const credentials = entry.credentials.filter(
            (key) => !reached(states, entry.option.provider, entry.option.model, companyPayer(key))
        );
        if (credentials.length === entry.credentials.length) return [entry];
        return credentials.length > 0 ? [{ ...entry, credentials }] : [];
    });
    if (open.length === 0) return "spend_limit";
    const max = policy.maxEffort;
    if (!max) return open;
    return open.map((entry) => ({
        ...entry,
        option: { ...entry.option, maxEffort: max },
        reasoning: capRouteReasoning(entry.reasoning, max)
    }));
}

/** The providers and models this person's keys reach. */
async function keyedModelOptions(
    userId: string,
    granted: PolarAccess,
    waitForWindows: boolean
): Promise<PolarProviderOption[]> {
    const sources = await polarKeySources(userId, granted);
    const served = [...sources.keys()].filter(polarServesProvider);
    if (served.length === 0) return [];
    const prefixes = new Map<string, string>();
    for (const slug of served) {
        const prefix = modelProviders().find((provider) => provider.slug === slug)?.modelPrefix;
        if (prefix) prefixes.set(prefix, slug);
    }
    const listed = async () => {
        if (prefixes.size === 0) return [];
        const models = await listCatalogModels([...prefixes.keys()]);
        // A new install has read no catalog yet, and its first picker would
        // leave out every provider that depends on it.
        return models.length === 0 && waitForWindows && (await ensureModelCatalog())
            ? listCatalogModels([...prefixes.keys()])
            : models;
    };
    const [catalogue, windows, keyLists] = await Promise.all([
        listed(),
        windowsBySlug(userId, served, granted, waitForWindows),
        keyListsBySlug(userId, served, granted, waitForWindows)
    ]);
    const options: PolarProviderOption[] = [];
    for (const slug of served) {
        const payers: Payer[] = [sources.get(slug) ?? "own"];
        const name = modelProviderName(slug);
        let models: PolarModelOption[];
        const outside = catalogProvider(slug);
        if (outside?.outsideIndex && outside.defaultModel.slug) {
            // Not in the index: the models its own endpoint listed at the last
            // refresh (`endpoint-models.ts`), then the one its row names when
            // that list does not carry it - which is all there is for an
            // endpoint that lists nothing without a key.
            const listed = (await latestCatalogModels(slug, ENDPOINT_MODELS_SHOWN)).map((model) =>
                catalogueOption(slug, name, model, null)
            );
            const model = outside.defaultModel.slug.slice(slug.length + 1);
            const named = model && !listed.some((entry) => entry.model === model);
            models = named ? [...listed, gatewayOption(slug, name, model)] : listed;
        } else if (slug === "azure") {
            // An Azure resource serves its deployments, named by whoever made
            // them (`azure-list.ts`).
            const credential = await polarCredentialFor(userId, slug, null, granted);
            models = credential
                ? azureDeploymentsFor(credential.secret).map((entry) => gatewayOption(slug, name, entry))
                : [];
        } else if (slug === GATEWAY_SLUG) {
            const credential = await polarCredentialFor(userId, slug, null, granted);
            models = credential?.gatewayModel
                ? [gatewayOption(slug, name, credential.gatewayModel)]
                : [];
        } else {
            models = catalogue
                .filter((model) => prefixes.get(model.provider) === slug)
                .filter((model) => loginListsModel(slug, model.modelId))
                .filter((model) => !isCloudProvider(slug) || cloudListsModel(slug, model.modelId))
                .map((model) =>
                    catalogueOption(
                        slug,
                        name,
                        model,
                        windows.get(slug)?.get(model.modelId) ?? null
                    )
                );
            if (slug === COPILOT_SLUG) {
                const credentials = await polarCredentialsFor(userId, slug, null, granted).catch(
                    () => []
                );
                models = copilotOptions(models, await copilotModelsFor(credentials), name);
            }
        }
        // What the provider itself lists to the key, all of it, when it was
        // read (`key-models.ts`); otherwise only what is current: the picker
        // and Automatic never offer a model the field has moved past
        // (`currentModels`).
        const live = keyLists.get(slug);
        let listUnreadable = false;
        if (slug === BEDROCK_SLUG) {
            const bedrock = await bedrockOptions(
                userId,
                granted,
                slug,
                name,
                models,
                catalogue,
                windows.get(slug)
            );
            if (bedrock) {
                models = bedrock.models;
                listUnreadable = bedrock.unreadable;
            }
        }
        models =
            slug === BEDROCK_SLUG && models.length > 0
                ? models
                : live && live.length > 0
                  ? live.map((entry) => {
                        const known = catalogue.find(
                            (model) =>
                                prefixes.get(model.provider) === slug && model.modelId === entry.id
                        );
                        return known
                            ? catalogueOption(
                                  slug,
                                  name,
                                  known,
                                  windows.get(slug)?.get(entry.id) ?? null
                              )
                            : { ...gatewayOption(slug, name, entry.id), name: entry.name };
                    })
                  : currentModels(models);
        if (models.length > 0) {
            options.push({
                provider: slug,
                name,
                payers,
                models,
                ...(takesTypedModels(slug) ? { typedModels: true } : {}),
                ...(listUnreadable ? { listUnreadable: true } : {})
            });
        }
    }
    return options;
}

const BEDROCK_SLUG = "amazon-bedrock";

/**
 * Amazon Bedrock's picker: the models this key's account can call, each under
 * the id Converse accepts (`bedrock-picker.ts`). Read from the account's own
 * list kept for the key (`bedrock-list.ts`, never waited on); until that is
 * there, or when the key cannot read it, the index's list with other Regions'
 * profile ids dropped and profile-only models translated. Null when the key is
 * not a readable Bedrock credential (the index's list stands as it is).
 */
async function bedrockOptions(
    userId: string,
    access: PolarAccess,
    slug: string,
    name: string,
    indexed: readonly PolarModelOption[],
    catalogue: readonly CatalogModel[],
    windows: ReadonlyMap<string, number> | undefined
): Promise<{ models: PolarModelOption[]; unreadable: boolean } | null> {
    const credential = await polarCredentialFor(userId, slug, null, access).catch(() => null);
    const cloud = credential?.secret ? readCloudSecret(credential.secret) : null;
    if (!credential || cloud?.provider !== "amazon-bedrock") return null;
    const snapshot = bedrockListFor(credential.secret);
    const choices: BedrockChoice[] = snapshot?.catalog
        ? choicesFromCatalog(snapshot.catalog, cloud.region)
        : choicesFromIndex(
              currentModels(indexed).map((entry) => ({ modelId: entry.model, name: entry.name })),
              cloud.region
          );
    const known = new Map<string, CatalogModel>();
    for (const model of catalogue) known.set(baseModelId(model.modelId), model);
    const models = choices.map((choice) => {
        const model = known.get(choice.baseId);
        const option = model
            ? catalogueOption(slug, name, model, windows?.get(model.modelId) ?? null)
            : gatewayOption(slug, name, choice.id);
        return { ...option, model: choice.id, name: choice.name };
    });
    return { models, unreadable: snapshot !== null && snapshot.catalog === null };
}

/**
 * Where a provider's model list is read with a person's key: the
 * OpenAI-compatible endpoint Polar sends their chats to. Null for a provider
 * with no such list (its own SDK, a cloud, a login, the gateway).
 */
function keyListEndpoint(
    slug: string,
    credential: ChatCredential
): { baseUrl: string; apiKey: string } | null {
    const reached = endpointForKey(slug, credential.secret);
    if (reached)
        return reached.endpoint.api === "anthropic"
            ? null
            : { baseUrl: reached.endpoint.baseUrl, apiKey: reached.apiKey };
    const compatible = OPENAI_COMPATIBLE_BASES[slug];
    if (compatible) return { baseUrl: compatible, apiKey: credential.secret };
    const own = catalogEndpoint(slug);
    if (own?.api === "openai")
        return { baseUrl: credential.baseUrl ?? own.baseUrl, apiKey: credential.secret };
    return null;
}

/** Each served provider's own model list, read with this person's key, for
 *  the providers that list one (`keyListEndpoint`): read for the picker
 *  (`wait`), only what was kept for a turn. */
async function keyListsBySlug(
    userId: string,
    served: readonly string[],
    access: PolarAccess,
    wait: boolean
): Promise<Map<string, readonly KeyListedModel[]>> {
    const lists = await Promise.all(
        served.map(async (slug) => {
            let models: readonly KeyListedModel[] | null;
            if (wait) {
                const credential = await polarCredentialFor(userId, slug, null, access).catch(
                    () => null
                );
                const endpoint = credential?.secret ? keyListEndpoint(slug, credential) : null;
                if (!endpoint) return null;
                models = await keyListedModels(userId, slug, endpoint).catch(() => null);
            } else {
                models = keptKeyListedModels(userId, slug);
            }
            return models && models.length > 0 ? ([slug, models] as const) : null;
        })
    );
    return new Map(lists.filter((entry) => entry !== null));
}

/** The windows each served provider's API reports, for the providers that
 *  report any. A provider that cannot be asked reports none. */
async function windowsBySlug(
    userId: string,
    served: readonly string[],
    access: PolarAccess,
    wait: boolean
): Promise<Map<string, ReadonlyMap<string, number>>> {
    const asked = served.filter((slug) => (WINDOW_PROVIDERS as readonly string[]).includes(slug));
    return new Map(
        await Promise.all(
            asked.map(async (slug) => {
                const credential = await polarCredentialFor(userId, slug, null, access).catch(
                    () => null
                );
                return [slug, await providerWindows(credential, { wait })] as const;
            })
        )
    );
}

function catalogueOption(
    slug: string,
    providerName: string,
    model: CatalogModel,
    providerContextTokens: number | null
): PolarModelOption {
    return {
        provider: slug,
        providerName,
        model: model.modelId,
        name: model.name,
        reasoning: model.reasoning,
        attachment: model.attachment,
        contextTokens: model.contextTokens,
        outputTokens: model.outputTokens,
        providerContextTokens,
        costInput: model.costInput,
        costOutput: model.costOutput,
        inputs: model.inputModalities ?? [],
        releaseDate: model.releaseDate
    };
}

const COPILOT_SLUG = "github-copilot";

// Every cooldown Automatic notes is mirrored to the database, so the other
// processes and the next start see it (`cooldown-store.ts`).
shareCooldownsWith(persistCooldown);

/** A pick's own provider's other paid models tried behind it, before any other
 *  provider: a plan that leaves out one model may well include the next
 *  (OpenRouter's `models[]` fallback). */
const SAME_PROVIDER_MORE = 3;

/** A provider's free models planned behind a pick, so one shared free model
 *  saturated upstream (OpenRouter's `:free` 429s) does not end the turn. */
const FREE_BEHIND = 3;

/**
 * The options with OpenRouter's no-credit standing applied: when every
 * OpenRouter key this person holds cannot pay (`openrouter-free.ts`), the
 * provider is noted as without credit - Automatic then offers it only free
 * models, and never sends a paid one a call it would refuse with a 402 - and
 * its free models are OpenRouter's own live list of free models that call
 * tools rather than the few the catalog lists. Anything OpenRouter cannot
 * answer leaves the options as they were.
 */
async function withOpenRouterStanding(
    userId: string,
    options: PolarProviderOption[],
    keysOf: (provider: string) => Promise<ChatCredential[]>
): Promise<PolarProviderOption[]> {
    const at = options.findIndex((entry) => entry.provider === "openrouter");
    if (at < 0) return options;
    const keys = await keysOf("openrouter");
    if (keys.length === 0) return options;
    const standing = await Promise.all(keys.map((key) => openRouterCannotPay(key.secret)));
    if (!standing.every((cannot) => cannot === true)) return options;
    noteNoCredit(userId, "openrouter");
    const live = await openRouterFreeModels();
    if (!live || live.length === 0) return options;
    const provider = options[at]!;
    const listed = new Map(provider.models.map((model) => [model.model, model]));
    const free: PolarModelOption[] = live.map(
        (model) =>
            listed.get(model.id) ?? {
                provider: "openrouter",
                providerName: provider.name,
                model: model.id,
                name: model.name,
                reasoning: model.reasoning,
                attachment: false,
                contextTokens: model.contextTokens,
                providerContextTokens: null,
                costInput: 0,
                costOutput: 0,
                inputs: [],
                releaseDate: model.releaseDate
            }
    );
    const next = [...options];
    next[at] = {
        ...provider,
        models: [...free, ...provider.models.filter((model) => !isFreeModel(model))]
    };
    return next;
}

/**
 * A Copilot login's models: the catalog's entries its own `/models` lists,
 * then the ones it lists that the catalog does not know yet, each with the
 * window Copilot reports. The catalog alone when Copilot could not be asked
 * (`copilotModels`). Pure.
 */
export function copilotOptions(
    catalogue: readonly PolarModelOption[],
    listed: readonly CopilotModel[] | null,
    providerName: string
): PolarModelOption[] {
    if (!listed) return [...catalogue];
    const byId = new Map(listed.map((model) => [model.id, model]));
    const known = catalogue
        .filter((option) => byId.has(option.model))
        .map((option) => ({
            ...option,
            providerContextTokens:
                byId.get(option.model)!.contextTokens ?? option.providerContextTokens
        }));
    const named = new Set(known.map((option) => option.model));
    const extra = listed
        .filter((model) => !named.has(model.id) && loginListsModel(COPILOT_SLUG, model.id))
        .map((model) => ({
            ...gatewayOption(COPILOT_SLUG, providerName, model.id),
            name: model.name,
            providerContextTokens: model.contextTokens
        }));
    return [...known, ...extra];
}

function gatewayOption(slug: string, providerName: string, model: string): PolarModelOption {
    return {
        provider: slug,
        providerName,
        model,
        name: model,
        reasoning: false,
        attachment: false,
        contextTokens: 0,
        providerContextTokens: null,
        costInput: null,
        costOutput: null,
        inputs: [],
        releaseDate: null,
        unlisted: true
    };
}

/**
 * A model id typed by hand, for a provider that takes one as is
 * (`takesTypedModels`): the provider answers for it, and a wrong id comes back
 * as its own refusal. Not one the index carries for that provider - a model
 * the picker stopped offering (`currentModels`) is one the field moved past,
 * and a thread still on it moves to a current one rather than staying.
 */
async function typedOption(
    provider: PolarProviderOption,
    model: string
): Promise<PolarModelOption | null> {
    if (!provider.typedModels || !core.SAFE_MODEL_ID.test(model)) return null;
    const prefix =
        modelProviders().find((entry) => entry.slug === provider.provider)?.modelPrefix ??
        provider.provider;
    try {
        if (await getCatalogModel(`${prefix}/${model}`)) return null;
    } catch {
        // The catalog could not be read: the id is taken as typed.
    }
    return gatewayOption(provider.provider, provider.name, model);
}

/** The AI SDK's provider-neutral reasoning level for each intelligence step. */
const REASONING: Readonly<Record<Intelligence, "low" | "medium" | "high" | "xhigh">> = {
    fast: "low",
    balanced: "medium",
    deep: "high",
    max: "xhigh"
};

/** The `reasoning` call option, or undefined for a model that does not reason:
 *  sending one to such a model is an error on some providers. */
export function reasoningFor(
    intelligence: Intelligence,
    option: Pick<PolarModelOption, "reasoning" | "maxEffort">
): (typeof REASONING)[Intelligence] | undefined {
    return option.reasoning ? REASONING[capEffort(intelligence, option.maxEffort)] : undefined;
}

/** Why a choice cannot be served, as a code the screen has words for. */
export type ModelRefusal =
    | "no_key"
    | "unknown_model"
    | "unsupported_kind"
    /** `auto:<name>` names no routing profile this person has. */
    | "unknown_profile"
    /** The call sends tools and no model it may land on calls them. */
    | "no_tool_model"
    /** The model group picked has used its monthly limit. */
    | "group_limit"
    /** The call sends images and no model it may land on reads them. */
    | "no_vision_model"
    /** The company rules do not let this person use the model. */
    | "model_not_allowed"
    /** A company spending limit is reached and nothing else may answer. */
    | "spend_limit";

export interface ResolvedModel {
    model: LanguageModel;
    option: PolarModelOption;
    credential: ChatCredential;
    /** Set when Automatic picked the model: the kind of turn it saw. */
    automatic?: AutoRoute;
    /** The models asked instead when this one is refused (`withStandIn`), in
     *  the order they are tried. */
    standIns?: readonly StandIn[];
    /** The model before any stand-in was wrapped around it, so adding one
     *  more keeps a single retry. */
    base?: LanguageModel;
    /** What the stand-ins were built from, for the same reason. */
    standInSources?: readonly StandInSource[];
    /** Runs with the kind of refusal the chosen model met, when a stand-in
     *  middleware saw it: Automatic remembers the provider for later turns. */
    onRefused?: (kind: FailureKind) => void;
    /** The router's plan and what it learned while walking it. */
    routed?: RoutedModel;
}

/** A model that may answer in place of the one chosen, and whether it did. */
export interface StandIn {
    option: PolarModelOption;
    credential: ChatCredential;
    used: () => boolean;
}

/** A model to add as a stand-in. */
export type StandInSource = Pick<ResolvedModel, "model" | "option" | "credential">;

/**
 * `resolved`, routed on to `sources` in order when its call is refused
 * (`router/chain.ts`). Adding stand-ins to a model that already has a plan
 * extends the same plan, so a turn walks one list.
 */
export function withStandIn(resolved: ResolvedModel, ...sources: StandInSource[]): ResolvedModel {
    if (sources.length === 0 && resolved.routed) return resolved;
    const head = stepsOf(resolved);
    const origin = head[0]!.provider;
    return {
        ...resolvedOf(
            [...head, ...sources.map(fixedStep)],
            (kind, provider) => {
                if (provider === origin) resolved.onRefused?.(kind);
            },
            false,
            resolved.routed?.context
        ),
        automatic: resolved.automatic,
        onRefused: resolved.onRefused,
        base: resolved.base ?? resolved.model
    };
}

/** A model to add as a stand-in, as the one step it is. */
function fixedStep(source: StandInSource): PlannedStep {
    return plannedStep(
        { option: source.option, credentials: [source.credential], build: () => source.model },
        source.credential
    );
}

/** The steps a resolved model walks: its plan, or the one model it is. */
function stepsOf(resolved: ResolvedModel): readonly PlannedStep[] {
    return (
        resolved.routed?.steps ?? [
            fixedStep({ ...resolved, model: resolved.base ?? resolved.model })
        ]
    );
}

/**
 * `resolved`, walking on to the plans of `others` once every step of its own
 * is refused: a turn whose model Polar chose keeps going on the next model
 * that can answer (`turn-fallback.ts`), the way OpenRouter walks a request's
 * `models` list. A model on a key already planned is not asked twice, the
 * whole plan stays within `STEPS_MOST`, and every refusal is remembered so the
 * next turn starts past a provider that cannot answer.
 */
export function followedBy(
    userId: string,
    resolved: ResolvedModel,
    others: readonly ResolvedModel[],
    /** Models that answer only once the ones before them were refused as busy
     *  or rate limited, after retries (`RouteStep.onlyAfter`): what stands in
     *  for a model the person picked by hand. */
    whenBusy: readonly ResolvedModel[] = []
): ResolvedModel {
    if (others.length === 0 && whenBusy.length === 0) return resolved;
    const all: PlannedStep[] = [];
    const seen = new Set<string>();
    const busyOnly = whenBusy.flatMap(stepsOf).map((step) => ({ ...step, onlyAfter: TRANSIENT_KINDS }));
    for (const step of [...[resolved, ...others].flatMap(stepsOf), ...busyOnly]) {
        const id = `${step.keyId ?? step.provider}/${step.modelId}`;
        if (seen.has(id)) continue;
        seen.add(id);
        all.push(step);
    }
    const steps = breadthFirst(all, STEPS_MOST);
    return {
        ...resolvedOf(
            steps,
            (kind, provider) => rememberRefusal(userId, provider, kind),
            // Polar chose the first step only when Automatic did; a model
            // picked by hand is always asked (`RouteHooks.firstYields`).
            Boolean(resolved.automatic),
            resolved.routed?.context ?? { userId }
        ),
        automatic: resolved.automatic,
        base: resolved.base ?? resolved.model
    };
}

/** The resolved model for a plan: its first step is the one chosen, the rest
 *  stand in, in order. */
function resolvedOf(
    steps: readonly PlannedStep[],
    onRefused?: (kind: FailureKind, provider: string, model: string) => void,
    chosenByPolar = false,
    context: RouteContext = {}
): ResolvedModel {
    const routed = routedModel(
        steps,
        (kind, step) => onRefused?.(kind, step.provider, step.option.model),
        chosenByPolar,
        context
    );
    const head = steps[0]!;
    return {
        model: routed.model,
        option: head.option,
        credential: head.credential,
        routed,
        standIns: steps.slice(1).map((step) => ({
            option: step.option,
            credential: step.credential,
            used: () => routed.answered() === step
        }))
    };
}

/** The model that actually answered: the stand-in that was asked, else the
 *  one chosen. */
export function answeredBy(
    resolved: Pick<ResolvedModel, "option" | "credential" | "standIns">
): Pick<ResolvedModel, "option" | "credential"> {
    return (resolved.standIns ?? []).find((entry) => entry.used()) ?? resolved;
}

/** Providers a stand-in's answer names at most. */
const PASSED_OVER_MOST = 6;

/**
 * Why the model that answered is not the one picked: each provider the turn
 * was routed past and what it said, once per provider and reason, so a free
 * model standing in for paid ones says which paid providers failed and how
 * (out of credit, the plan does not include the model). Empty when the pick
 * answered. Pure.
 */
export function passedOverProviders(
    resolved: Pick<ResolvedModel, "routed">
): Array<{ provider: string; kind: FailureKind }> {
    const passed = resolved.routed?.passedOver?.() ?? [];
    const out: Array<{ provider: string; kind: FailureKind }> = [];
    for (const { step, kind } of passed) {
        const provider = step.option.providerName;
        if (out.some((entry) => entry.provider === provider && entry.kind === kind)) continue;
        out.push({ provider, kind });
        if (out.length >= PASSED_OVER_MOST) break;
    }
    return out;
}

/** One model a turn asked and why it did not answer, as a failure lists it. */
export interface TriedModel {
    provider: string;
    model: string;
    kind: FailureKind;
    key?: string;
}

/**
 * Who a failed turn names, and what it tried. The last one refused after
 * the last answer; otherwise the step that answered (its stream broke later),
 * never the chosen model by default - a turn that walked seven steps and
 * ended on Cerebras's refusal must not say Mistral refused. `tried` lists
 * every refusal when more than one model was asked, so the reader sees the
 * whole walk; empty otherwise. Pure.
 */
export function failedTurn(
    resolved: Pick<ResolvedModel, "option" | "credential" | "standIns" | "routed">
): { option: PolarModelOption; credential: ChatCredential; tried: TriedModel[] } {
    const routed = resolved.routed;
    const refusals = routed?.refusals() ?? [];
    // `refusals` holds only what refused after the last answer, so when there
    // is one, the turn ended on it: the step that answered earlier (a tool
    // loop's first step) did not fail. Naming it put Bedrock's name on
    // Venice's "out of credit".
    const named = refusals.at(-1)?.step ?? routed?.answered() ?? resolved;
    const asked = new Set(refusals.map((entry) => entry.step));
    // One step refused twice for the same reason is one entry; the same model
    // on two keys is two, each named by its key.
    const once = refusals.filter(
        (entry, index) =>
            refusals.findIndex(
                (other) => other.step === entry.step && other.kind === entry.kind
            ) === index
    );
    const keysOf = new Map<string, Set<string>>();
    for (const { step } of once) {
        const id = `${step.provider}/${step.modelId}`;
        keysOf.set(id, (keysOf.get(id) ?? new Set()).add(step.keyId ?? ""));
    }
    const tried =
        asked.size > 1
            ? once.slice(-TRIED_MOST).map(({ step, kind }) => {
                  const shared = (keysOf.get(`${step.provider}/${step.modelId}`)?.size ?? 0) > 1;
                  const key = shared ? step.credential.keyName?.slice(0, 40) : undefined;
                  return {
                      provider: step.option.providerName,
                      model: step.option.name,
                      kind,
                      ...(key ? { key } : {})
                  };
              })
            : [];
    return { option: named.option, credential: named.credential, tried };
}

/** What a refusal of `provider` teaches Automatic for this person's next
 *  turns: no credit offers only its free models for a while; a refused key,
 *  a rate limit or an outage puts the provider last for a few minutes. A
 *  model busy or gone is the model's, not the provider's: a gone one is left
 *  out of Automatic for a day (`noteModelGone`). */
export function rememberRefusal(
    userId: string,
    provider: string,
    kind: FailureKind,
    model?: string
): void {
    if (kind === "model" && model) noteModelGone(userId, provider, model);
    if (kind === "credit" || kind === "paid") noteNoCredit(userId, provider);
    else if (kind === "key" || kind === "rate" || kind === "down") {
        noteProviderFailure(userId, provider);
    }
}

/**
 * The model for a choice, checked against what this person may use: the
 * provider must have a key they can spend and the model must be one the
 * picker would have offered.
 */
export async function resolvePolarModel(
    userId: string,
    choice: ModelChoice,
    signals: TurnSignals = PLAIN_TURN,
    access?: PolarAccess,
    options: ResolveOptions = {}
): Promise<ResolvedModel | ModelRefusal> {
    if (choice.kind !== "language") return "unsupported_kind";
    const granted = access ?? (await polarAccessFor(userId));
    if (isAutomatic(choice)) {
        // `auto`, `auto:<strategy>` and `auto:<profile>` are all Automatic,
        // routed by the profile and strategy the id names (`routing.ts`).
        const routing = await polarRouting(userId);
        const request = await routeRequestFor(userId, routing, choice.model, options.ask);
        if (request === "unknown_profile") return "unknown_profile";
        return resolveAutomatic(userId, signals, granted, options, request);
    }
    // A panel of models and a judge (`quality/fusion-resolve.ts`), loaded on use.
    if (choice.provider === "fusion") {
        return (await import("@/lib/polar/quality/fusion-resolve")).resolveFusion(
            userId,
            choice,
            signals,
            granted,
            options.fusion
        );
    }
    if (choice.provider === MODEL_GROUP_PROVIDER) {
        return resolveGroup(userId, choice.model, granted, options);
    }
    if (!allowsModel(granted.company ?? UNRESTRICTED, choice.provider, choice.model)) return "model_not_allowed";
    const listed = await polarModelOptions(userId, granted);
    // The subscription is planned like any model, as the first step or a
    // fallback, only while a computer that runs it is online.
    const catalogue = await withSubscription(userId, listed, undefined, granted);
    // A ChatGPT plan model stored without its account is the first account that lists it.
    const wanted = planProviderFor(catalogue, choice.provider, choice.model);
    const provider = catalogue.find((entry) => entry.provider === wanted);
    if (!provider) return "no_key";
    if (choice.payer && !provider.payers.includes(choice.payer)) return "no_key";
    const option =
        provider.models.find((model) => model.model === choice.model) ??
        (await typedOption(provider, choice.model));
    if (!option) return "unknown_model";
    const needs = options.ask?.needs ?? NO_NEEDS;
    if (!fitsNeeds(option, needs)) return needsRefusal(needs, [option]);
    const held = onComputer(wanted)
        ? [await computerCredential(wanted)]
        : await polarCredentialsFor(
              userId,
              choice.provider,
              choice.payer,
              granted,
              choice.keyOwner ?? null
          );
    const credentials = options.keyId ? held.filter((key) => key.keyId === options.keyId) : held;
    // The same Claude on the person's own subscription, right after their
    // Anthropic keys, while a computer that runs it is online.
    const narrowed = choice.keyOwner !== undefined;
    const subscription =
        choice.provider === "anthropic" && !narrowed
            ? subscriptionModelFor(option.model, catalogue)
            : null;
    if (credentials.length === 0 && !subscription) return "no_key";
    const routing = await polarRouting(userId);
    const keysOf = credentialCache(userId, granted);
    const entries: PlanEntry[] = [];
    // A model picked by hand falls back through the default profile's list.
    const profile = activeProfileOf(routing);
    if (credentials.length > 0)
        entries.push(entryOf(userId, option, credentials, catalogue, options.reasoning));
    if (subscription) {
        entries.push(
            entryOf(userId, subscription, [SUBSCRIPTION_CREDENTIAL], catalogue, options.reasoning)
        );
    }
    // The same model on the person's other ChatGPT accounts, as a provider's
    // other keys are walked: one account at its limit does not end a run.
    // And whenever the picked account is cooling down, so the model moves to one
    // that is ready.
    const pickedOut = credentials.some((key) => (key.coolingUntil?.getTime() ?? 0) > Date.now());
    if ((options.planAccounts || pickedOut) && isChatgptPlanProvider(wanted)) {
        for (const other of catalogue) {
            if (other.provider === wanted || !isChatgptPlanProvider(other.provider)) continue;
            const same = other.models.find((model) => model.model === choice.model);
            if (!same || !fitsNeeds(same, needs)) continue;
            const credential = await computerCredential(other.provider);
            entries.push(entryOf(userId, same, [credential], catalogue, options.reasoning));
        }
    }
    // An exact pick is the model used and no other: nothing stands in for it
    // where the reader would not see that something did (BUG-0309).
    // With picked models kept to themselves (`pinnedFallsBack` off) the free
    // stand-in stays out too: the model picked answers, or the turn says why.
    const standsIn = !narrowed && pickedStandsIn(options, routing.pinnedFallsBack);
    if (standsIn) {
        entries.push(
            ...(await fallbackEntries(userId, profile.fallbacks, catalogue, keysOf, needs))
        );
        await endOnZen(entries, userId, granted, signals, catalogue);
    }
    const kept = await companyEntries(userId, entries, granted);
    if (typeof kept === "string") return kept;
    const steps = await planSteps(kept, async () => !(await polarLimitReached(userId)));
    return resolvedOf(
        steps,
        (kind, slug, model) => rememberRefusal(userId, slug, kind, model),
        false,
        routeContext(
            userId,
            options.ask,
            (await conversationModels(userId, routing, options.ask?.conversation)).previous
        )
    );
}

/** Who a call is for and the conversation it continues, for the router. */
function routeContext(
    userId: string,
    ask: RouteAsk | undefined,
    previous: StickyModel | null
): RouteContext {
    const conversation = ask?.conversation ?? null;
    return {
        userId,
        surface: ask?.surface ?? "chat",
        conversation,
        handoff: previous ? { provider: previous.provider, model: previous.model } : null
    };
}

/** OpenCode Zen's free tier as the last step of a plan (`zen-stand-in.ts`). */
async function endOnZen(
    entries: PlanEntry[],
    userId: string,
    access: PolarAccess,
    signals: TurnSignals,
    catalogue: readonly PolarProviderOption[]
): Promise<void> {
    const last = entries.at(-1)?.option.provider ?? null;
    try {
        // The catalog is this person's keys (`polarKeySources`), read once
        // already: a provider paid as "own" is a key of their own.
        const ownKey = catalogue.some((provider) => provider.payers.includes("own"));
        const step = await zenLastStep(access, last, {
            needsAttachment: signals.files > 0,
            ownKey
        });
        if (step) entries.push(entryOf(userId, step.option, [step.credential], []));
    } catch (error) {
        // The free tier is a last resort; failing to read it never fails a turn.
        console.warn("polar: could not add the free stand-in", error);
    }
}

/** What a caller outside the composer may ask of a resolution. */
export interface ResolveOptions {
    /** One stored key the first model must spend, as a tier pinned it. */
    keyId?: string | null;
    /** The effort the first model runs at (`routing.ts`); its fallbacks keep
     *  their own. */
    reasoning?: RouteTarget["reasoning"];
    /** Walk the fallback list even for a model named by hand: a coding tool's
     *  tier is configured routing, not a pick the person made in the moment. */
    fallBack?: boolean;
    /** The model named is the only one asked: no fallback list and no free
     *  stand-in, whatever routing says. For a caller that cannot show the
     *  reader which model answered, such as a Polar Code session; a refusal
     *  then ends the call with the picked model's own reason. */
    exact?: boolean;
    /** Also walk the same model on the person's other ChatGPT accounts. */
    planAccounts?: boolean;
    /** What the caller knows of the call: its conversation, its task type,
     *  what it needs of a model (`router/profile-route.ts`). */
    ask?: RouteAsk;
    /** For a Fusion choice: the request's own panel and where its calls are
     *  recorded (`quality/fusion-resolve.ts`). */
    fusion?: import("@/lib/polar/quality/fusion-resolve").FusionOptions;
}

/**
 * The stand-in credential for a model no key pays for. A ChatGPT plan account
 * is named by its sign-in row, so a limit it hits is written there, the router
 * passes it over until the reset, and its usage says which account paid.
 */
async function computerCredential(provider: string): Promise<ChatCredential> {
    const plain = { ...SUBSCRIPTION_CREDENTIAL, provider };
    const keyId = planAccountOf(provider);
    if (!keyId) return plain;
    try {
        const row = await prisma.userModelKey.findUnique({
            where: { id: keyId },
            select: { coolingUntil: true, coolingReason: true }
        });
        return { ...plain, keyId, coolingUntil: row?.coolingUntil, coolingReason: row?.coolingReason };
    } catch (error) {
        console.error("polar: could not read a plan account's state", error);
        return { ...plain, keyId };
    }
}

/** The keys of each provider for one call, read once per provider. */
function credentialCache(userId: string, access: PolarAccess) {
    const read = new Map<string, Promise<ChatCredential[]>>();
    return (provider: string): Promise<ChatCredential[]> => {
        if (onComputer(provider))
            return computerCredential(provider).then((credential) => [credential]);
        if (!read.has(provider)) {
            read.set(provider, polarCredentialsFor(userId, provider, null, access));
        }
        return read.get(provider)!;
    };
}

/** A model on one of the deployment's model servers, over its own transport
 *  (`server-models/transport.ts`): the host here is a placeholder the fetch
 *  replaces with the server's address. */
function serverLanguageModel(userId: string, id: string): LanguageModel {
    const ref = serverModels.readServerModelId(id);
    if (!ref) throw new Error("polar: not a server model");
    return createOpenAICompatible({
        name: "polaris-server",
        baseURL: "http://engine/v1",
        includeUsage: true,
        // Loaded on the first call: the transport reaches SSH and the database.
        // The answer names the model's profile and carries the person's preset
        // (`local-models/runtime.ts`), and is timed on its way back.
        fetch: (async (input: RequestInfo | URL, init?: RequestInit) => {
            // Checked again where the model is called, not only where it was listed.
            const gate = await import("@/lib/polar/server-models/model-access");
            const allowed = await gate.modelGate(userId, await polarAccessFor(userId));
            if (!allowed(ref.engineId, ref.tag)) throw new Error("polar: model not shared with you");
            const [runtime, presets] = await Promise.all([
                import("@/lib/polar/local-models/runtime"),
                import("@/lib/polar/local-models/presets")
            ]);
            const modelKey = `${serverModels.SERVER_MODELS_PROVIDER}/${id}`;
            return runtime.answerFetch(ref.engineId, ref.tag, () =>
                presets.presetFor(userId, modelKey)
            )(input, init);
        }) as typeof fetch
    })(ref.tag);
}

/** A model to plan, on these keys. */
function entryOf(
    userId: string,
    option: PolarModelOption,
    credentials: readonly ChatCredential[],
    options: readonly PolarProviderOption[],
    reasoning?: RouteTarget["reasoning"]
): PlanEntry {
    const models = options.find((entry) => entry.provider === option.provider)?.models ?? [];
    return {
        option,
        credentials,
        reasoning,
        build: (credential) =>
            option.provider === serverModels.SERVER_MODELS_PROVIDER
                ? serverLanguageModel(userId, option.model)
                : option.provider === localModels.LOCAL_MODELS_PROVIDER
                  ? subscriptionLanguageModel(
                        userId,
                        option.model,
                        localModels.readLocalModelId(option.model)
                    )
                  : isClaudePlanProvider(option.provider)
                    ? subscriptionLanguageModel(userId, option.model, undefined, claudeAccountOf(option.provider) ?? undefined)
                    : isChatgptPlanProvider(option.provider)
                      ? chatgptPlanLanguageModel(userId, option.model, planAccountOf(option.provider) ?? undefined)
                      : languageModel(
                          credential,
                          option.model,
                          freeVariantOf(option.provider, option.model, models),
                          () => noteNoCredit(userId, option.provider)
                      )
    };
}

/**
 * The person's fallback list as plan entries: each model they may still use,
 * on the one key it names or on every key held for its provider. An entry
 * whose provider, model or key is gone is skipped rather than failing the turn.
 */
async function fallbackEntries(
    userId: string,
    targets: readonly RouteTarget[],
    options: readonly PolarProviderOption[],
    keysOf: (provider: string) => Promise<ChatCredential[]>,
    needs: CallNeeds = NO_NEEDS
): Promise<PlanEntry[]> {
    const entries: PlanEntry[] = [];
    for (const target of targets) {
        // A group on a routing list is its members, while its limit leaves room.
        if (target.provider === MODEL_GROUP_PROVIDER) {
            entries.push(...(await groupEntries(userId, target.model, options, keysOf, needs)));
            continue;
        }
        const provider = planProviderFor(options, target.provider, target.model);
        const option = options
            .find((entry) => entry.provider === provider)
            ?.models.find((model) => model.model === target.model);
        if (!option || !fitsNeeds(option, needs)) continue;
        const keys = await keysOf(provider);
        const credentials = target.keyId ? keys.filter((key) => key.keyId === target.keyId) : keys;
        if (credentials.length === 0) continue;
        entries.push(entryOf(userId, option, credentials, options, target.reasoning));
    }
    return entries;
}

/**
 * A group's members as plan entries, in the order written, each marked with the
 * group so what it spends counts against the group's limit. Empty when the
 * group is gone or its limit is used up.
 */
async function groupEntries(
    userId: string,
    groupId: string,
    options: readonly PolarProviderOption[],
    keysOf: (provider: string) => Promise<ChatCredential[]>,
    needs: CallNeeds
): Promise<PlanEntry[]> {
    const group = await findModelGroup(userId, groupId);
    if (!group || groupCapReached(group, await groupSpend(group.id))) return [];
    const entries = await fallbackEntries(userId, group.members, options, keysOf, needs);
    return entries.map((entry) => ({ ...entry, groupId: group.id }));
}

/**
 * A model group picked as the model (`groups/shared.ts`): its members and
 * nothing else - no routing list and no free stand-in, so its limit is the
 * most it can cost. The router walks past a refused member and passes over one
 * still cooling down. In `rotation` each new conversation, and each run, starts
 * one key further along, and stays there while the conversation is sticky.
 */
async function resolveGroup(
    userId: string,
    groupId: string,
    access: PolarAccess,
    resolve: ResolveOptions
): Promise<ResolvedModel | ModelRefusal> {
    const group = await findModelGroup(userId, groupId);
    if (!group) return "unknown_model";
    if (groupCapReached(group, await groupSpend(group.id))) return "group_limit";
    const [listed] = await Promise.all([polarModelOptions(userId, access), hydrateCooldowns(userId)]);
    const catalogue = await withSubscription(userId, listed, undefined, access);
    const keysOf = credentialCache(userId, access);
    const needs = resolve.ask?.needs ?? NO_NEEDS;
    const members = await fallbackEntries(userId, group.members, catalogue, keysOf, needs);
    if (members.length === 0) return "no_key";
    const permitted = await companyEntries(userId, members, access);
    if (typeof permitted === "string") return permitted;
    const routing = await polarRouting(userId);
    const { previous } = await conversationModels(userId, routing, resolve.ask?.conversation);
    let entries = permitted;
    if (group.mode === "rotation") {
        const each = permitted.flatMap((entry) =>
            entry.credentials.map((credential) => ({ ...entry, credentials: [credential] }))
        );
        const kept = each.findIndex(
            (entry) => entry.option.provider === previous?.provider && entry.option.model === previous.model
        );
        entries = rotated(each, kept >= 0 ? kept : nextTurn(userId, `${MODEL_GROUP_PROVIDER}:${group.id}`));
    }
    const steps = await planSteps(
        entries.map((entry) => ({ ...entry, groupId: group.id })),
        async () => !(await polarLimitReached(userId))
    );
    return resolvedOf(
        steps,
        (kind, slug, model) => rememberRefusal(userId, slug, kind, model),
        true,
        routeContext(userId, resolve.ask, previous)
    );
}

/**
 * The AI SDK model for a credential. `free` is the model's no-cost variant on
 * OpenRouter, when the catalog lists one: an account with no credit is
 * answered by it rather than refused (`credit.ts`).
 */
export function languageModel(
    credential: ChatCredential,
    model: string,
    free: string | null = null,
    onNoCredit?: () => void
): LanguageModel {
    const apiKey = credential.secret;
    if (isCloudProvider(credential.provider)) return cloudLanguageModel(apiKey, model);
    switch (credential.provider) {
        case "anthropic":
            // A key not tied to one workspace names its workspace on every call.
            return createAnthropic({
                apiKey,
                headers: anthropicWorkspaceHeaders(credential.workspaceId)
            })(model);
        case "openai":
            return createOpenAI({ apiKey })(model);
        case "google-ai":
            return createGoogle({ apiKey })(model);
        case "github-copilot":
            return copilotModel(credential, model);
        case "gitlab":
            return gitlabModel(credential, model);
        case ZEN_FREE_SLUG:
            return createOpenAICompatible({
                name: "opencode",
                baseURL: zenBaseUrl(model),
                apiKey,
                includeUsage: true,
                fetch: providerRequestFetch(ZEN_FREE_SLUG)
            })(model);
        case GATEWAY_SLUG:
            return createOpenAICompatible({
                name: "gateway",
                baseURL: credential.baseUrl ?? "",
                apiKey: apiKey || undefined,
                includeUsage: true,
                // A person's own endpoint reaches public addresses only, checked at
                // every connect; the deployment's (an administrator's) may be on
                // the local network, like an Ollama beside Polaris.
                fetch: providerRequestFetch(
                    GATEWAY_SLUG,
                    credential.source !== "instance"
                        ? configuredFetch(OWN_ENDPOINT_STREAM_MS)
                        : undefined
                )
            })(model);
        default: {
            // A key that carries its own address (Cloudflare's account) is split
            // into the endpoint and the credential sent there.
            const keyed = endpointForKey(credential.provider, apiKey);
            if (!keyed && credential.provider === "cloudflare-workers-ai")
                throw new Error("polar: a Workers AI key is account_id:token");
            if (keyed && keyed.apiKey !== apiKey) {
                return createOpenAICompatible({
                    name: credential.provider,
                    baseURL: keyed.endpoint.baseUrl,
                    apiKey: keyed.apiKey,
                    includeUsage: true,
                    fetch: providerRequestFetch(credential.provider)
                })(model);
            }
            const endpoint =
                PROVIDER_ENDPOINTS[credential.provider] ?? catalogEndpoint(credential.provider);
            // An endpoint read from the store rather than written here (the
            // index's, an operator's own) is an address somebody else chose, so
            // every call to it goes through the guarded fetch.
            // Shaped for the provider's family on the way out (`quality/provider-request.ts`).
            const fetch = keyedFetch(
                credential.provider,
                apiKey,
                providerRequestFetch(
                    credential.provider,
                    catalogAddressed(credential.provider)
                        ? endpointFetch(catalogProvider(credential.provider)?.source === "custom")
                        : undefined
                )
            );
            if (endpoint?.api === "anthropic") {
                return createAnthropic({ apiKey, baseURL: endpoint.baseUrl, fetch })(model);
            }
            if (endpoint?.api === "responses") {
                return statelessResponses(createOpenAI({ apiKey, baseURL: endpoint.baseUrl, fetch }).responses(model));
            }
            if (endpoint?.api === "mistral") {
                return createMistral({ apiKey, baseURL: endpoint.baseUrl, fetch })(model);
            }
            const baseURL = OPENAI_COMPATIBLE_BASES[credential.provider] ?? endpoint?.baseUrl;
            if (!baseURL) throw new Error(`polar: no client for ${credential.provider}`);
            const client = createOpenAICompatible({
                name: credential.provider,
                baseURL,
                apiKey,
                includeUsage: true,
                fetch
            });
            if (credential.provider !== "openrouter") return client(model);
            return wrapLanguageModel({
                model: client(model),
                middleware: creditMiddleware(free ? () => client(free) : null, onNoCredit)
            });
        }
    }
}

/** Most models a provider reached by its own endpoint offers in the picker. */
const ENDPOINT_MODELS_SHOWN = 100;

/** How long a call to a stored endpoint may take, streamed answer included. */
const ENDPOINT_TIMEOUT_MS = 10 * 60_000;

/** Whether this provider is reached at an address the catalog store holds
 *  rather than one this file or the endpoint table names. */
export function catalogAddressed(provider: string): boolean {
    if (provider in PROVIDER_ENDPOINTS || provider in OPENAI_COMPATIBLE_BASES) return false;
    const row = catalogProvider(provider);
    return Boolean(row?.baseUrl) && row?.source !== "seed";
}

const guarded = new Map<boolean, typeof fetch>();
/** The fetch a stored endpoint is called with: one an administrator added
 *  (`local`) may be on the local network, any other is public only. */
function endpointFetch(local: boolean): typeof fetch {
    const known = guarded.get(local);
    if (known) return known;
    const made = configuredFetch(ENDPOINT_TIMEOUT_MS, local);
    guarded.set(local, made);
    return made;
}

/** Providers that serve other providers' models under their own ids, so a
 *  model one provider refuses can still be asked through them. */
export const AGGREGATOR_PROVIDERS: readonly string[] = ["openrouter"];

/** Release tags a provider adds to a model's name that do not change the model. */
const MODEL_TAGS = new Set(["versatile", "instant", "instruct", "latest", "preview", "chat", "it"]);

/**
 * What a model is called whoever serves it, to find the same model on an
 * aggregator: the name after the vendor, without a `:variant`, the release
 * tags above or a trailing date, and with dots and dashes read alike - Groq's
 * `llama-3.3-70b-versatile` and OpenRouter's `meta-llama/llama-3.3-70b-instruct`
 * are one model. Pure.
 */
export function modelIdentity(modelId: string): string {
    const name = modelId.toLowerCase().split("/").pop()!.split(":")[0]!;
    const parts = name.split(/[-_.]/).filter(Boolean);
    while (parts.length > 1) {
        const last = parts[parts.length - 1]!;
        if (MODEL_TAGS.has(last) || /^\d{4,8}$/.test(last)) parts.pop();
        else break;
    }
    return parts.join("-");
}

/**
 * The same model on each aggregator this person holds a key for, as plan
 * entries: a rate limit, a spent account or an outage at one provider is
 * answered by the same model elsewhere before another model is asked. A free
 * variant is never taken for the paid model.
 */
async function sameModelEntries(
    userId: string,
    option: PolarModelOption,
    options: readonly PolarProviderOption[],
    keysOf: (provider: string) => Promise<ChatCredential[]>
): Promise<PlanEntry[]> {
    const identity = modelIdentity(option.model);
    const entries: PlanEntry[] = [];
    for (const provider of AGGREGATOR_PROVIDERS) {
        if (provider === option.provider) continue;
        const twin = options
            .find((entry) => entry.provider === provider)
            ?.models.find(
                (model) =>
                    modelIdentity(model.model) === identity &&
                    isFreeModel(model) === isFreeModel(option)
            );
        if (!twin) continue;
        const keys = await keysOf(provider);
        if (keys.length > 0) entries.push(entryOf(userId, twin, keys, options));
    }
    return entries;
}

/**
 * The same model as `option` through an aggregator this person may spend on,
 * planned as a model of its own, or null when none serves it.
 */
export async function sameModelElsewhere(
    userId: string,
    option: PolarModelOption,
    access: PolarAccess
): Promise<ResolvedModel | null> {
    const options = await polarModelOptions(userId, access);
    const entries = await sameModelEntries(
        userId,
        option,
        options,
        credentialCache(userId, access)
    );
    if (entries.length === 0) return null;
    const kept = await companyEntries(userId, entries, access);
    if (typeof kept === "string") return null;
    const steps = await planSteps(kept, async () => !(await polarLimitReached(userId)));
    return steps.length > 0
        ? resolvedOf(
              steps,
              (kind, slug, model) => rememberRefusal(userId, slug, kind, model),
              false,
              { userId }
          )
        : null;
}

/**
 * The model Automatic answers a turn with: the first candidate a key is held
 * for, on each of its provider's keys, then - in this order - for a paid
 * pick its own provider's next few paid candidates (`SAME_PROVIDER_MORE`),
 * the same model on an aggregator, its own provider's next free candidate,
 * the person's fallback list, and the first candidate of every other
 * provider they may spend on, with that provider's first free candidate
 * behind a paid one - one key read each, the plan bounded by
 * `STEPS_MOST` with a place kept for every key (`breadthFirst`). Another provider's key from this Polaris
 * is offered only while the administrator's ceilings leave room, as the turn
 * itself would be. A provider that refused for want of credit lately is
 * offered only its free models. "no_key" when no candidate has a key.
 */
async function resolveAutomatic(
    userId: string,
    signals: TurnSignals,
    access: PolarAccess,
    resolve: ResolveOptions = {},
    request: RouteRequest
): Promise<ResolvedModel | ModelRefusal> {
    const [listed] = await Promise.all([
        polarModelOptions(userId, access),
        hydrateCooldowns(userId),
        hydrateRouteStats()
    ]);
    const keysOf = credentialCache(userId, access);
    const options = await withOpenRouterStanding(userId, listed, keysOf);
    const profile = request.profile;
    const context = routeContext(userId, resolve.ask, request.previous);
    if (profile.pool === "chain" && profile.fallbacks.length > 0) {
        return resolveChain(userId, signals, access, resolve, request, options, keysOf, context);
    }
    const ruled = automaticCandidates(
        options,
        signals,
        failingProviders(userId),
        unpaidProviders(userId),
        garbledModels(userId),
        unusableModels(userId)
    );
    // Only models that can take the call: one that sends tools or images is
    // never handed to a model that would ignore them.
    const fitting = surestFor(
        ruled.filter((option) => fitsNeeds(option, request.needs)),
        request.needs
    );
    if (ruled.length > 0 && fitting.length === 0) return needsRefusal(request.needs, ruled);
    const candidates = orderForRoute(fitting, (option) => option, {
        ...request,
        pool: "automatic"
    });
    const route = autoRoute(signals);
    let refused: ModelRefusal = "no_key";
    for (const [index, option] of candidates.entries()) {
        const credentials = await keysOf(option.provider);
        if (credentials.length === 0) continue;
        const later = candidates.slice(index + 1);
        // Same provider first: the turn's provider tools and options are that
        // provider's, and the purse its ceiling was checked against.
        const mine = later.filter((entry) => entry.provider === option.provider);
        const free = mine.filter(isFreeModel).slice(0, FREE_BEHIND);
        // A key refused for credit keeps only its free steps (the router), so
        // the paid ones behind a pick cost nothing on an account without it.
        const paid = isFreeModel(option)
            ? []
            : mine.filter((entry) => !isFreeModel(entry)).slice(0, SAME_PROVIDER_MORE);
        const entries: PlanEntry[] = [
            entryOf(userId, option, credentials, options, resolve.reasoning),
            ...paid.map((entry) => entryOf(userId, entry, credentials, options)),
            ...(await sameModelEntries(userId, option, options, keysOf)),
            ...free.map((entry) => entryOf(userId, entry, credentials, options)),
            ...(await fallbackEntries(userId, profile.fallbacks, options, keysOf, request.needs))
        ];
        const seen = new Set([option.provider]);
        for (const entry of later) {
            if (seen.has(entry.provider)) continue;
            seen.add(entry.provider);
            const keys = await keysOf(entry.provider);
            if (keys.length === 0) continue;
            entries.push(entryOf(userId, entry, keys, options));
            // A key with no credit still answers with its provider's free
            // models - the router keeps only free steps on a key refused for
            // credit - so a pick brings the provider's first few free ones
            // behind it. Without it an account with no credit that answered
            // yesterday on a free model fails the whole turn on a paid one.
            const free = later
                .filter(
                    (other) =>
                        other !== entry && other.provider === entry.provider && isFreeModel(other)
                )
                .slice(0, isFreeModel(entry) ? FREE_BEHIND - 1 : FREE_BEHIND);
            for (const other of free) entries.push(entryOf(userId, other, keys, options));
        }
        await endOnZen(entries, userId, access, signals, options);
        const kept = await companyEntries(userId, entries, access);
        // Every step behind this pick is over a limit: the next candidate.
        if (typeof kept === "string") {
            refused = kept;
            continue;
        }
        const steps = await planSteps(kept, async () => !(await polarLimitReached(userId)));
        return {
            ...resolvedOf(
                steps,
                (kind, slug, model) => rememberRefusal(userId, slug, kind, model),
                true,
                context
            ),
            automatic: route,
            onRefused: (kind) => rememberRefusal(userId, option.provider, kind)
        };
    }
    return refused;
}

/**
 * A profile that keeps to its own list (`pool: "chain"`): only the models on
 * it that can take the call, in the order its strategy ranks them (as written
 * for `custom`), the conversation's sticky model first, each on the key it
 * names or on every key held for its provider; then OpenCode Zen's free tier,
 * as every plan ends. "no_key" when no model on the list has a key.
 */
async function resolveChain(
    userId: string,
    signals: TurnSignals,
    access: PolarAccess,
    resolve: ResolveOptions,
    request: RouteRequest,
    options: readonly PolarProviderOption[],
    keysOf: (provider: string) => Promise<ChatCredential[]>,
    context: RouteContext
): Promise<ResolvedModel | ModelRefusal> {
    const listed = request.profile.fallbacks.flatMap((target) => {
        const option = options
            .find((entry) => entry.provider === target.provider)
            ?.models.find((model) => model.model === target.model);
        return option ? [{ target, option }] : [];
    });
    const fitting = listed.filter((entry) => fitsNeeds(entry.option, request.needs));
    if (listed.length > 0 && fitting.length === 0) {
        return needsRefusal(
            request.needs,
            listed.map((entry) => entry.option)
        );
    }
    const ordered = orderForRoute(fitting, (entry) => entry.option, { ...request, pool: "chain" });
    // The first model runs at the effort the call asked; the rest at their own.
    const targets = ordered.map((entry, index) =>
        index === 0 && resolve.reasoning && entry.target.reasoning === "inherit"
            ? { ...entry.target, reasoning: resolve.reasoning }
            : entry.target
    );
    const entries = await fallbackEntries(userId, targets, options, keysOf, request.needs);
    if (entries.length === 0) return "no_key";
    await endOnZen(entries, userId, access, signals, options);
    const kept = await companyEntries(userId, entries, access);
    if (typeof kept === "string") return kept;
    const steps = await planSteps(kept, async () => !(await polarLimitReached(userId)));
    const lead = kept[0]!.option.provider;
    return {
        ...resolvedOf(
            steps,
            (kind, slug, model) => rememberRefusal(userId, slug, kind, model),
            true,
            context
        ),
        automatic: autoRoute(signals),
        onRefused: (kind) => rememberRefusal(userId, lead, kind)
    };
}

/**
 * The plan of an app's call (`gateway/app-plan.ts`): the models it may use, in
 * the order decided there, each on the key its connection names. Nothing else
 * stands behind them, no fallback list and no free tier.
 */
export async function resolveAppModel(
    userId: string,
    access: PolarAccess,
    candidates: readonly { connection: { keyId: string | null }; option: PolarModelOption }[],
    catalogue: readonly PolarProviderOption[],
    ask: RouteAsk
): Promise<ResolvedModel | ModelRefusal> {
    const targets: RouteTarget[] = candidates.slice(0, STEPS_MOST).map(({ connection, option }) => ({
        provider: option.provider,
        model: option.model,
        keyId: connection.keyId,
        reasoning: "inherit"
    }));
    const entries = await fallbackEntries(
        userId,
        targets,
        catalogue,
        credentialCache(userId, access),
        ask.needs ?? NO_NEEDS
    );
    if (entries.length === 0) return "no_key";
    const kept = await companyEntries(userId, entries, access);
    if (typeof kept === "string") return kept;
    const steps = await planSteps(kept, async () => !(await polarLimitReached(userId)));
    const lead = kept[0]!.option.provider;
    return {
        ...resolvedOf(
            steps,
            (kind, slug, model) => rememberRefusal(userId, slug, kind, model),
            true,
            routeContext(userId, ask, null)
        ),
        onRefused: (kind) => rememberRefusal(userId, lead, kind)
    };
}
