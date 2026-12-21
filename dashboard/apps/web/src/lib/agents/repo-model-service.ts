/**
 * What a repository's model picker offers, and what Automatic means at run time.
 *
 * The picker lists the same sources Polar Code lists - API keys, the Claude and
 * ChatGPT plans, the person's machines and servers - because one list is what
 * people expect everywhere a model is chosen. A repository run is handed
 * provider API keys only (`runSecretsFor`): a plan's sign-in and a machine's
 * local models are not carried into a GitHub Actions job or a runner, so those
 * sources are listed greyed with the reason instead of being offered and then
 * failing at the first run.
 *
 * Server-only.
 */

import * as core from "@polaris/core";
import type { PolarOrg } from "@/lib/polar/shelf";
import { modelProviders } from "@/lib/agents/agent-providers";
import { agentOptionsFor } from "@/lib/agents/agent-readiness";
import { listCatalogModels } from "@/lib/agents/model-catalog";
import { onComputer, polarCatalogue } from "@/lib/polar/models";
import type { SourceProblem } from "@/lib/polar/source-problems";
import { codeComposerFor } from "@/lib/polar/agents/composer-agents";
import { modelDefault } from "@/lib/agents/model-default";
import { polarSourcesFor, type CodeSource } from "@/lib/polar/agents/code-sources";
import { repoSlugKey, type RepoSourceRefusal } from "@/lib/agents/repo-model";

/** What the picker needs to draw, choose and explain every source. */
export interface RepoModelChoices {
    sources: CodeSource[];
    problems: SourceProblem[];
    /** `repoSlugKey(source, model)` -> the `provider/model` a repository stores. */
    slugs: Record<string, string>;
    /** Sources a repository run cannot use, with why. */
    unavailable: Record<string, RepoSourceRefusal>;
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

/** Why a source is no use to a repository run, or null when it is. */
export function refusalFor(
    source: Pick<CodeSource, "kind" | "polarProvider" | "logo">
): RepoSourceRefusal | null {
    if (source.kind === "machine") return "machine";
    if (source.kind === "server") return "server";
    if (source.kind === "subscription") return "plan";
    const provider = source.polarProvider ?? (source.kind === "polar" ? source.logo : null);
    // An API key is what a run is handed; anything else here is a plan or a computer.
    if (!provider) return "plan";
    return onComputer(provider) ? "plan" : null;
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
    const [composer, chat] = await Promise.all([
        agentOptionsFor(userId).then((options) => codeComposerFor(userId, options, org)),
        polarCatalogue(userId).catch(() => [])
    ]);
    const sources = [...composer.sources, ...polarSourcesFor(chat, composer.sources)];

    const slugs: Record<string, string> = {};
    const unavailable: Record<string, RepoSourceRefusal> = {};
    const prefixes: Record<string, string> = {};
    for (const source of sources) {
        const refusal = refusalFor(source);
        if (refusal) {
            unavailable[source.key] = refusal;
            continue;
        }
        const provider = source.polarProvider ?? source.logo ?? "";
        if (source.typedModels) prefixes[source.key] = prefixOf(provider);
        for (const model of source.models) {
            const slug = slugFor(model.provider || provider, model.model);
            if (slug) slugs[repoSlugKey(source.key, model.model)] = slug;
        }
    }

    const { names, efforts } = await catalogFacts(Object.values(slugs));
    return { sources, problems: [...(composer.problems ?? [])], slugs, unavailable, prefixes, efforts, names };
}
