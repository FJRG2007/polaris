/**
 * What a repository's model picker offers, and what Automatic means at run time.
 *
 * The picker lists the same sources Polar Code lists - API keys, the Claude and
 * ChatGPT plans, the person's machines and servers - because one list is what
 * people expect everywhere a model is chosen. A repository run is handed provider
 * API keys (`runSecretsFor`) and never a plan's sign-in. A model only this
 * instance can reach - a ChatGPT or Claude plan, a computer's local models, a
 * deployment server - is called THROUGH this instance's model API with a key made
 * for the one run (`run-model-key.ts`), so it is offered too, stored as
 * `polaris/<provider>/<model>`. What still cannot work is listed grayed with the
 * reason: a machine's own tool sign-in stays on that machine, GitHub's runners
 * need a public address to call back to, and Polar must be allowed.
 *
 * Server-only.
 */

import * as core from "@polaris/core";
import type { PolarOrg } from "@/lib/polar/shelf";
import { modelProviders } from "@/lib/agents/agent-providers";
import { agentOptionsFor } from "@/lib/agents/agent-readiness";
import { listCatalogModels } from "@/lib/agents/model-catalog";
import { onComputer, polarCatalogue, subscriptionModelFor } from "@/lib/polar/models";
import { polarAccessFor } from "@/lib/polar/access";
import { publicAppUrl } from "@/lib/domain-service";
import { MODEL_GROUP_PROVIDER } from "@/lib/polar/groups/shared";
import {
    CHATGPT_PLAN_PROVIDER,
    CLAUDE_PLAN_PROVIDER,
    claudeProviderOf,
    isClaudePlanProvider,
    planProviderFor,
    planProviderOf
} from "@/lib/polar/chatgpt-plan/accounts";
import type { SourceProblem } from "@/lib/polar/source-problems";
import { codeComposerFor } from "@/lib/polar/agents/composer-agents";
import { modelDefault } from "@/lib/agents/model-default";
import { polarSourcesFor, type CodeSource } from "@/lib/polar/agents/code-sources";
import { instanceModelSlug, repoSlugKey, type RepoSourceRefusal } from "@/lib/agents/repo-model";

/** What the picker needs to draw, choose and explain every source. */
export interface RepoModelChoices {
    sources: CodeSource[];
    problems: SourceProblem[];
    /** `repoSlugKey(source, model)` -> the `provider/model` a repository stores. */
    slugs: Record<string, string>;
    /** Sources a repository run cannot use whatever it runs on, with why. */
    unavailable: Record<string, RepoSourceRefusal>;
    /** Sources a run reaches through this instance's model API. They are listed
     *  and usable, except on GitHub's runners when `publicAddress` is false
     *  (`unavailableFor`). */
    viaInstance: string[];
    /** Whether this instance has an address GitHub's runners can call. */
    publicAddress: boolean;
    /** The effort steps a stored model offers, when the catalog publishes them. */
    efforts: Record<string, string[]>;
    /** For a usable source: the prefix a model id typed by hand is stored under. */
    prefixes: Record<string, string>;
    /** A stored model's name, for the table and the picker's label. */
    names: Record<string, string>;
}

/** The `provider/` a provider's model slugs start with. */
function prefixOf(provider: string): string {
    return modelProviders().find((entry) => entry.slug === provider)?.modelPrefix ?? provider;
}

/** The slug a repository stores for a provider's model: the catalog's own prefix. */
function slugFor(provider: string, model: string | null): string | null {
    const id = model ?? modelDefault(provider) ?? null;
    if (!id) return null;
    const prefix = prefixOf(provider);
    const slug = id.startsWith(`${prefix}/`) ? id : `${prefix}/${id}`;
    return core.agentModelSchema.safeParse(slug).success ? slug : null;
}

type SourceFacts = Pick<CodeSource, "kind" | "polarProvider" | "logo"> & Partial<Pick<CodeSource, "accountId">>;

/**
 * How a source reaches a repository run: "key" (the provider key it is handed),
 * "instance" (through this instance's model API), or why it cannot.
 */
export function routeFor(source: SourceFacts): "key" | "instance" | RepoSourceRefusal {
    if (source.kind === "machine") return "machine";
    if (source.kind === "server") return "server";
    if (source.kind === "subscription") return "instance";
    const provider = source.polarProvider ?? (source.kind === "polar" ? source.logo : null);
    // An API key is what a run is handed; anything else here is a plan or a computer.
    if (!provider) return "plan";
    // A model group is resolved by this instance, member by member.
    return onComputer(provider) || provider === MODEL_GROUP_PROVIDER ? "instance" : "key";
}

/** Why a source is no use to a repository run on any runner, or null when it is. */
export function refusalFor(source: SourceFacts): RepoSourceRefusal | null {
    const route = routeFor(source);
    return route === "key" || route === "instance" ? null : route;
}

interface Served {
    provider: string;
    model: string;
}

/** The provider and model id this instance's API names a source's model by, or
 *  null when it does not serve it. A plan signed in under Accounts is the plan
 *  chat lists, matched by its models. */
export function instanceModelOf(
    source: SourceFacts,
    model: { provider: string; model: string | null },
    chat: readonly { provider: string; models: readonly { model: string }[] }[]
): Served | null {
    if (!model.model) return null;
    if (source.kind === "polar") {
        const provider = model.provider || source.polarProvider || "";
        return provider ? { provider, model: model.model } : null;
    }
    // A plan is its own account's group in chat: the one that lists the model,
    // else (stored before accounts) the first account that does. A Claude
    // account the chat has no group for is the first Claude one (every account
    // lists the same families), or the computer's own sign-in.
    const chatgpt = source.accountId ? planProviderOf(source.accountId) : CHATGPT_PLAN_PROVIDER;
    const claudeOwn = source.accountId ? claudeProviderOf(source.accountId) : CLAUDE_PLAN_PROVIDER;
    const claude = chat.some((entry) => entry.provider === claudeOwn)
        ? claudeOwn
        : (chat.find((entry) => isClaudePlanProvider(entry.provider))?.provider ?? CLAUDE_PLAN_PROVIDER);
    const provider =
        source.logo === "anthropic"
            ? claude
            : source.logo === "openai"
              ? planProviderFor(chat, chatgpt, model.model)
              : null;
    const listed = chat.find((entry) => entry.provider === provider);
    if (!provider || !listed) return null;
    if (listed.models.some((entry) => entry.model === model.model)) return { provider, model: model.model };
    if (!isClaudePlanProvider(provider)) return null;
    // The plan serves a family (opus, sonnet, haiku), not a dated model id.
    const family = subscriptionModelFor(model.model, [listed] as unknown as Parameters<typeof subscriptionModelFor>[1]);
    return family ? { provider, model: family.model } : null;
}

/** Names and effort steps the catalog holds for these slugs. One read per call. */
export async function catalogFacts(
    slugs: readonly string[]
): Promise<{ names: Record<string, string>; efforts: Record<string, string[]> }> {
    const prefixes = [...new Set(slugs.map((slug) => slug.split("/")[0] ?? "").filter(Boolean))];
    const wanted = new Set(slugs);
    const names: Record<string, string> = {};
    const efforts: Record<string, string[]> = {};
    if (prefixes.length === 0) return { names, efforts };
    const rows = await listCatalogModels(prefixes).catch(() => []);
    for (const row of rows) {
        if (!wanted.has(row.slug)) continue;
        names[row.slug] = row.name;
        if (row.effortRungs.length > 0) efforts[row.slug] = row.effortRungs;
    }
    return { names, efforts };
}

/** Every source the picker lists, with the model each choice stores. */
export async function repoModelChoices(userId: string, org?: PolarOrg): Promise<RepoModelChoices> {
    const [composer, chat, access, address] = await Promise.all([
        agentOptionsFor(userId).then((options) => codeComposerFor(userId, options, org)),
        polarCatalogue(userId).catch(() => []),
        polarAccessFor(userId).catch(() => null),
        publicAppUrl().catch(() => null)
    ]);
    const listed = [...composer.sources, ...polarSourcesFor(chat, composer.sources)];

    const sources: CodeSource[] = [];
    const slugs: Record<string, string> = {};
    const unavailable: Record<string, RepoSourceRefusal> = {};
    const viaInstance: string[] = [];
    const prefixes: Record<string, string> = {};
    const names: Record<string, string> = {};
    for (const source of listed) {
        const route = routeFor(source);
        if (route !== "key" && route !== "instance") {
            unavailable[source.key] = route;
            sources.push(source);
            continue;
        }
        if (route === "instance") {
            const kept = source.models.filter((model) => {
                const served = instanceModelOf(source, model, chat);
                const slug = served ? instanceModelSlug(served.provider, served.model) : null;
                if (!slug) return false;
                slugs[repoSlugKey(source.key, model.model)] = slug;
                names[slug] = model.name;
                return true;
            });
            // A plan this instance serves no model of is no use, and says so.
            if (kept.length === 0) unavailable[source.key] = "plan";
            // The instance's model API is behind Polar's own permission.
            else if (access && !access.use) unavailable[source.key] = "polar";
            else viaInstance.push(source.key);
            sources.push({ ...source, models: kept });
            continue;
        }
        sources.push(source);
        const provider = source.polarProvider ?? source.logo ?? "";
        if (source.typedModels) prefixes[source.key] = prefixOf(provider);
        for (const model of source.models) {
            const slug = slugFor(model.provider || provider, model.model);
            if (slug) slugs[repoSlugKey(source.key, model.model)] = slug;
        }
    }

    const keyed = Object.values(slugs).filter((slug) => !slug.startsWith("polaris/"));
    const facts = await catalogFacts(keyed);
    return {
        sources,
        problems: [...(composer.problems ?? [])],
        slugs,
        unavailable,
        viaInstance,
        publicAddress: address !== null,
        prefixes,
        efforts: facts.efforts,
        names: { ...names, ...facts.names }
    };
}
