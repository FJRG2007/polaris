/**
 * Code's model-first choice: the person picks a model from one of their
 * sources - a linked subscription, an API key, the deployment's keys, a
 * machine's own sign-in - and Polaris works out which engine runs it. The
 * coding tool is never something they pick or see.
 *
 * Everything here is pure and client-safe, so the composer, the server that
 * re-resolves every start, and the tests read the same rules.
 *
 * The rules live in one table, `SOURCE_RULES`, keyed by the credential a
 * source signs in with (the catalog's `credentials[].env`). Each lists the
 * engines that can use it, the vendor's own tool first. The resolver keeps to
 * the engines the catalog actually offers for that account, so a rule can
 * order engines but never add one the catalog does not declare.
 */

import { z } from "zod";
import * as core from "@polaris/core";
import type { AgentModel, ModelPolicy } from "@/lib/polar/agents/shared";
import { modelFacts, type FactSource, type ModelFacts } from "@/lib/polar/model-facts";
import { polarSourceKey } from "@/lib/polar/picker-order";

/** Polar's own runtime: the chat model answers, no session is started. */
export const POLAR_RUNTIME = "polar";
/** The multi-provider tool that runs Polar's keys when a session is needed. */
export const POLAR_KEYS_ENGINE = "opencode";

export type CodeSourceKind = "subscription" | "apiKey" | "machine" | "server" | "polar";

/** One rule: what a credential is, whose it is, and what can run it. */
export interface SourceRule {
    /** The i18n key under `polar.code.sources`. */
    readonly id: string;
    readonly kind: "subscription" | "apiKey";
    readonly vendor: string;
    /** `IntegrationLogo` slug, or null to draw the engine's own mark. */
    readonly logo: string | null;
    /** Preferred first: the vendor's own tool, then the rest. */
    readonly engines: readonly string[];
}

/**
 * Credential -> engines. The one place a source is tied to a tool.
 *
 * - A subscription or plan runs on its vendor's own tool, the only one that
 *   can sign in with it.
 * - An Anthropic or OpenAI API key runs on that vendor's tool, which accepts
 *   the key; OpenCode reads the same key and is the fallback.
 * - Anything else (OpenRouter, Groq, ... on Account > AI keys) is a Polar
 *   source: Polar's own runtime, or OpenCode when a session is needed
 *   (`resolveCodeEngine`).
 */
export const SOURCE_RULES: Readonly<Record<string, SourceRule>> = {
    CLAUDE_CODE_OAUTH_TOKEN: {
        id: "claudePlan",
        kind: "subscription",
        vendor: "Anthropic",
        logo: "anthropic",
        engines: ["claude"]
    },
    ANTHROPIC_API_KEY: {
        id: "anthropicKey",
        kind: "apiKey",
        vendor: "Anthropic",
        logo: "anthropic",
        engines: ["claude", POLAR_KEYS_ENGINE]
    },
    CODEX_CHATGPT_AUTH: {
        id: "chatgptPlan",
        kind: "subscription",
        vendor: "OpenAI",
        logo: "openai",
        engines: ["codex"]
    },
    OPENAI_API_KEY: {
        id: "openaiKey",
        kind: "apiKey",
        vendor: "OpenAI",
        logo: "openai",
        engines: ["codex", POLAR_KEYS_ENGINE]
    },
    COPILOT_DEVICE_AUTH: {
        id: "copilotPlan",
        kind: "subscription",
        vendor: "GitHub",
        logo: "github",
        engines: ["copilot"]
    },
    GH_TOKEN: {
        id: "githubToken",
        kind: "apiKey",
        vendor: "GitHub",
        logo: "github",
        engines: ["copilot"]
    },
    GEMINI_GOOGLE_AUTH: {
        id: "googleAccount",
        kind: "subscription",
        vendor: "Google",
        logo: "google-ai",
        engines: ["gemini"]
    },
    GEMINI_API_KEY: {
        id: "geminiKey",
        kind: "apiKey",
        vendor: "Google",
        logo: "google-ai",
        engines: ["gemini"]
    },
    CURSOR_API_KEY: {
        id: "cursorKey",
        kind: "apiKey",
        vendor: "Cursor",
        logo: null,
        engines: ["cursor"]
    },
    AUGGIE_ACCOUNT_AUTH: {
        id: "augmentAccount",
        kind: "subscription",
        vendor: "Augment Code",
        logo: null,
        engines: ["auggie"]
    },
    AMP_API_KEY: { id: "ampKey", kind: "apiKey", vendor: "Amp", logo: null, engines: ["amp"] },
    FACTORY_API_KEY: {
        id: "factoryKey",
        kind: "apiKey",
        vendor: "Factory",
        logo: null,
        engines: ["droid"]
    },
    CLINE_API_KEY: {
        id: "clineKey",
        kind: "apiKey",
        vendor: "Cline",
        logo: null,
        engines: ["cline"]
    },
    XAI_API_KEY: { id: "xaiKey", kind: "apiKey", vendor: "xAI", logo: null, engines: ["grok"] },
    KIMI_API_KEY: {
        id: "kimiKey",
        kind: "apiKey",
        vendor: "Moonshot AI",
        logo: null,
        engines: ["kimi"]
    },
    DEVIN_API_KEY: {
        id: "devinKey",
        kind: "apiKey",
        vendor: "Cognition",
        logo: null,
        engines: ["devin"]
    },
    DEVIN_ACCOUNT_AUTH: {
        id: "devinAccount",
        kind: "subscription",
        vendor: "Cognition",
        logo: null,
        engines: ["devin"]
    },
    KIMI_ACCOUNT_HOME: {
        id: "kimiAccount",
        kind: "subscription",
        vendor: "Moonshot AI",
        logo: null,
        engines: ["kimi"]
    },
    PI_ACCOUNT_HOME: {
        id: "piAccount",
        kind: "subscription",
        vendor: "Earendil",
        logo: null,
        engines: ["pi"]
    },
    AUTOHAND_ACCOUNT_HOME: {
        id: "autohandAccount",
        kind: "subscription",
        vendor: "Autohand",
        logo: null,
        engines: ["autohand"]
    },
    AI_GATEWAY_API_KEY: {
        id: "vercelGatewayKey",
        kind: "apiKey",
        vendor: "Vercel",
        logo: null,
        engines: ["fx"]
    },
    KIRO_API_KEY: {
        id: "kiroKey",
        kind: "apiKey",
        vendor: "Amazon",
        logo: null,
        engines: ["kiro"]
    },
    KILO_API_KEY: {
        id: "kiloKey",
        kind: "apiKey",
        vendor: "Kilo Code",
        logo: null,
        engines: ["kilocode"]
    },
    MISTRAL_API_KEY: {
        id: "mistralKey",
        kind: "apiKey",
        vendor: "Mistral AI",
        logo: null,
        engines: ["vibe"]
    },
    META_API_KEY: { id: "metaKey", kind: "apiKey", vendor: "Meta", logo: null, engines: ["muse"] },
    AUTOHAND_API_KEY: {
        id: "autohandKey",
        kind: "apiKey",
        vendor: "Autohand",
        logo: null,
        engines: ["autohand"]
    },
    KIMCHI_API_KEY: {
        id: "kimchiKey",
        kind: "apiKey",
        vendor: "Kimchi",
        logo: null,
        engines: ["kimchi"]
    },
    PRIME_API_KEY: {
        id: "primeKey",
        kind: "apiKey",
        vendor: "Prime Intellect",
        logo: null,
        engines: ["prime-agent"]
    },
    MINIMAX_API_KEY: {
        id: "minimaxKey",
        kind: "apiKey",
        vendor: "MiniMax",
        logo: null,
        engines: ["minimax-code"]
    },
    DEEPSEEK_API_KEY: {
        id: "deepseekKey",
        kind: "apiKey",
        vendor: "DeepSeek",
        logo: null,
        engines: ["deepseek-harness"]
    },
    MEMCODE_API_TOKEN: {
        id: "memcodeToken",
        kind: "apiKey",
        vendor: "memcode",
        logo: null,
        engines: ["memcode"]
    },
    NOUS_API_KEY: {
        id: "nousKey",
        kind: "apiKey",
        vendor: "Nous Research",
        logo: null,
        engines: ["hermes"]
    },
    OPENROUTER_API_KEY: {
        id: "openrouterKey",
        kind: "apiKey",
        vendor: "OpenRouter",
        logo: null,
        engines: ["hermes"]
    },
    STAKPAK_API_KEY: {
        id: "stakpakKey",
        kind: "apiKey",
        vendor: "Stakpak",
        logo: null,
        engines: ["stakpak"]
    }
};

/** The vendors whose own tool can run on a machine's sign-in, one each. */
const MACHINE_ENGINES: readonly string[] = ["claude", "codex", "gemini", "copilot", "cursor"];

/** The rule a vendor's own tool answers for, for a source with no credential
 *  of its own (a machine's sign-in, the deployment's environment). */
function ruleOfEngine(engine: string): SourceRule | null {
    return Object.values(SOURCE_RULES).find((rule) => rule.engines[0] === engine) ?? null;
}

/** What `agentOptionsFor` offers, as much of it as a source needs. */
export interface SourceOption {
    readonly key: string;
    readonly cli: string;
    readonly readiness: core.AgentReadiness;
    readonly accountId: string | null;
    readonly account: string | null;
    readonly mine: boolean | null;
    readonly machine: boolean;
    readonly apiKey: boolean;
    /** The credential the account signs in with; null for the machine and plain rows. */
    readonly env?: string | null;
}

/** A model a source can serve. `model` null is the account's own default. */
export interface CodeSourceModel {
    readonly provider: string;
    readonly model: string | null;
    readonly name: string;
    /** What the picker says beside the name; absent when nothing is known. */
    readonly facts?: ModelFacts;
    /** Set when the tool reported a faster tier for it. */
    readonly fast?: boolean;
}

export interface CodeSource {
    /** "account:<id>", "machine:<engine>", "server:<engine>" or "polar:<provider>". */
    readonly key: string;
    readonly kind: CodeSourceKind;
    /** The rule's i18n id, or the provider's name for a Polar source. */
    readonly label: string;
    readonly vendor: string;
    readonly logo: string | null;
    /** The account's name or address; null where there is none. */
    readonly account: string | null;
    readonly mine: boolean | null;
    readonly readiness: core.AgentReadiness;
    /** The engines that can run it, preferred first. Never shown. */
    readonly engines: readonly string[];
    readonly accountId: string | null;
    readonly machine: boolean;
    /** The chat provider an API key also is, so it is listed once. */
    readonly polarProvider: string | null;
    /** For a Polar source: whose key pays. */
    readonly payer: "own" | "instance" | null;
    readonly models: readonly CodeSourceModel[];
    /** For a Polar source: whether a model id typed by hand reaches the
     *  provider as is (`takesTypedModels`). Absent is no. */
    readonly typedModels?: boolean;
}

/** A model list a source keeps to, from the engine's saved settings. */
export interface EnginePolicy {
    readonly models: readonly AgentModel[];
    readonly modelPolicy: ModelPolicy;
}

export const accountSourceKey = (id: string) => `account:${id}`;
export const machineSourceKey = (engine: string) => `machine:${engine}`;
export const serverSourceKey = (engine: string) => `server:${engine}`;
export { polarSourceKey };
export const isPolarSource = (key: string) => key.startsWith("polar:");

/**
 * The source a running session signs in with, for a model changed mid-session:
 * only that source's models are offered, because the change keeps the session's
 * sign-in and only swaps the model. Its account when it picked one, else the
 * machine's own sign-in or the deployment's; null when none of them is listed.
 */
export function liveSourceFor(
    sources: readonly CodeSource[],
    session: {
        readonly cli: string;
        readonly accountId: string | null;
        readonly useMachineLogin: boolean;
    }
): CodeSource | null {
    const keys = session.accountId
        ? [accountSourceKey(session.accountId)]
        : session.useMachineLogin
          ? [machineSourceKey(session.cli)]
          : [machineSourceKey(session.cli), serverSourceKey(session.cli)];
    for (const key of keys) {
        const found = sources.find(
            (source) => source.key === key && source.engines.includes(session.cli)
        );
        if (found) return found;
    }
    return null;
}

/** The chat provider slug an API key credential is (`modelProviders()`). */
const POLAR_PROVIDER_OF: Readonly<Record<string, string>> = {
    ANTHROPIC_API_KEY: "anthropic",
    OPENAI_API_KEY: "openai",
    GEMINI_API_KEY: "google-ai"
};

/** Candidates in the rule's order, then the rest in the catalog's. */
function ordered(candidates: readonly string[], rule: SourceRule | null): string[] {
    const preferred = (rule?.engines ?? []).filter((engine) => candidates.includes(engine));
    return [...preferred, ...candidates.filter((engine) => !preferred.includes(engine))];
}

/** The key one account's own model list is kept under in `NativeModelLists`:
 *  a tool signed in on two accounts (two ChatGPT plans) can list different models. */
export const accountModelsKey = (engine: string, accountId: string) => `${engine}:${accountId}`;

/** What a tool itself reported it runs, by engine (`native-models.ts`). */
export type NativeModelLists = ReadonlyMap<
    string,
    readonly { id: string; name: string; provider: string; fast?: boolean }[]
>;

/** A model as the catalog and Chat's providers list it. */
type ListedModel = CodeSourceModel & { readonly model: string };

/** The `facts` field of a listed model, or nothing. */
const factsOf = (model: { facts?: ModelFacts } | undefined) =>
    model?.facts ? { facts: model.facts } : {};

/**
 * The models an engine serves, kept to its saved list when it must keep to it.
 *
 * The tool's own list, where it has reported one, comes before the public
 * index's: it is what the tool, signed in the way it is, accepts. The index
 * fills in what the tool did not name. Only for a tool Polaris can hand a model
 * to - a listed model the tool is never told about would be a choice that does
 * nothing.
 */
function modelsOf(
    engine: string | undefined,
    catalogue: readonly ListedModel[],
    policies: ReadonlyMap<string, EnginePolicy>,
    native: NativeModelLists = new Map(),
    accountId: string | null = null
): CodeSourceModel[] {
    const provider = engine ? core.agentCliById(engine)?.model?.provider : undefined;
    const own =
        (engine && accountId ? native.get(accountModelsKey(engine, accountId)) : undefined) ??
        (engine ? native.get(engine) : undefined) ??
        [];
    const fast = (model: string | undefined) =>
        own.some((entry) => entry.id === model && entry.fast) ? { fast: true } : {};
    // The tool lists its default first, which is the model none picked means.
    const fallback: CodeSourceModel = {
        provider: provider ?? "",
        model: null,
        name: "",
        ...fast(own[0]?.id)
    };
    if (!engine || !provider) return [fallback];
    const policy = policies.get(engine);
    const known = (model: string) =>
        catalogue.find((entry) => entry.provider === provider && entry.model === model);
    const named = (model: string) => known(model)?.name ?? model;
    const facts = (model: string) => factsOf(known(model));
    const listed = (policy?.models ?? [])
        .filter((entry) => entry.provider === provider)
        .map((entry) => ({
            provider,
            model: entry.model,
            name: named(entry.model),
            ...facts(entry.model),
            ...fast(entry.model)
        }));
    if (policy?.modelPolicy === "required" && listed.length > 0) return listed;
    const reported = own
        .filter((entry) => !listed.some((other) => other.model === entry.id))
        .map((entry) => ({
            provider,
            model: entry.id,
            name: entry.name && entry.name !== entry.id ? entry.name : named(entry.id),
            ...facts(entry.id),
            ...fast(entry.id)
        }));
    const offered = new Set([...listed, ...reported].map((entry) => entry.model));
    return [
        fallback,
        ...listed,
        ...reported,
        ...catalogue
            .filter((entry) => entry.provider === provider && !offered.has(entry.model))
            .map((entry) => ({ provider, model: entry.model, name: entry.name, ...factsOf(entry) }))
    ];
}

/**
 * The person's sources, from the tool-and-account rows the session start
 * already offers. One per linked account or key (however many tools read it),
 * one per vendor for a machine's own sign-in, and one per vendor the
 * deployment's environment signs in with. Own before the deployment's.
 */
export function codeSourcesFor(
    options: readonly SourceOption[],
    catalogue: readonly { provider: string; model: string; name: string }[] = [],
    policies: ReadonlyMap<string, EnginePolicy> = new Map(),
    native: NativeModelLists = new Map()
): CodeSource[] {
    const accounts = new Map<string, SourceOption[]>();
    const machines: SourceOption[] = [];
    const servers: SourceOption[] = [];
    for (const option of options) {
        if (option.accountId) {
            accounts.set(option.accountId, [...(accounts.get(option.accountId) ?? []), option]);
        } else if (option.machine) {
            if (MACHINE_ENGINES.includes(option.cli)) machines.push(option);
        } else if (option.readiness === "ready" && ruleOfEngine(option.cli)) {
            servers.push(option);
        }
    }
    const sources: CodeSource[] = [];
    for (const [accountId, rows] of accounts) {
        const first = rows[0]!;
        const env = rows.find((row) => row.env)?.env ?? null;
        const rule = env ? (SOURCE_RULES[env] ?? null) : null;
        const engines = ordered(
            rows.map((row) => row.cli),
            rule
        );
        sources.push({
            key: accountSourceKey(accountId),
            kind: rule?.kind ?? (first.apiKey ? "apiKey" : "subscription"),
            label: rule?.id ?? (first.apiKey ? "otherKey" : "otherPlan"),
            vendor: rule?.vendor ?? "",
            logo: rule?.logo ?? null,
            account: first.account,
            mine: first.mine,
            readiness: rows.some((row) => row.readiness === "ready") ? "ready" : first.readiness,
            engines,
            accountId,
            machine: false,
            polarProvider: env && first.apiKey ? (POLAR_PROVIDER_OF[env] ?? null) : null,
            payer: null,
            models: modelsOf(engines[0], catalogue, policies, native, accountId)
        });
    }
    sources.sort((left, right) => Number(left.mine === false) - Number(right.mine === false));
    for (const option of servers) {
        const rule = ruleOfEngine(option.cli)!;
        sources.push({
            key: serverSourceKey(option.cli),
            kind: "server",
            label: rule.id,
            vendor: rule.vendor,
            logo: rule.logo,
            account: null,
            mine: false,
            readiness: option.readiness,
            engines: [option.cli],
            accountId: null,
            machine: false,
            polarProvider: null,
            payer: null,
            models: modelsOf(option.cli, catalogue, policies, native)
        });
    }
    for (const option of machines) {
        const rule = ruleOfEngine(option.cli);
        sources.push({
            key: machineSourceKey(option.cli),
            kind: "machine",
            label: rule?.id ?? "otherPlan",
            vendor: rule?.vendor ?? "",
            logo: rule?.logo ?? null,
            account: null,
            mine: null,
            readiness: "unknown",
            engines: [option.cli],
            accountId: null,
            machine: true,
            polarProvider: null,
            payer: null,
            models: modelsOf(option.cli, catalogue, policies, native)
        });
    }
    return sources;
}

/** Chat's providers as Polar sources, minus the API keys already listed as
 *  sources of their own (an Anthropic key runs on Anthropic's tool). */
export function polarSourcesFor(
    providers: readonly {
        provider: string;
        name: string;
        payers: readonly ("own" | "instance")[];
        models: readonly (ListedModel & FactSource)[];
        typedModels?: boolean;
    }[],
    sources: readonly CodeSource[]
): CodeSource[] {
    const covered = new Set(
        sources.flatMap((source) => (source.polarProvider ? [source.polarProvider] : []))
    );
    return providers
        .filter((provider) => !covered.has(provider.provider) && provider.models.length > 0)
        .map((provider) => {
            const payer = provider.payers[0] ?? null;
            return {
                key: polarSourceKey(provider.provider),
                kind: "polar" as const,
                label: provider.name,
                vendor: provider.name,
                logo: provider.provider,
                account: null,
                mine: payer === null ? null : payer === "own",
                readiness: "ready" as const,
                engines: [POLAR_RUNTIME, POLAR_KEYS_ENGINE],
                accountId: null,
                machine: false,
                polarProvider: provider.provider,
                payer,
                models: provider.models.map((model) => ({
                    provider: model.provider,
                    model: model.model,
                    name: model.name,
                    facts: modelFacts(model)
                })),
                typedModels: provider.typedModels === true
            };
        });
}

/**
 * An API key's source with every model chat lists for its provider.
 *
 * The key's source comes from the tool (a capped, engine-shaped list), while
 * the same key in chat lists the provider's whole catalog. Code offers both:
 * the provider's models beyond what the tool named are added after them, only
 * where the key reaches the provider as is (a source with a chat provider) and
 * its engine takes a model from Polaris. They are listed under the engine's own
 * provider, the one `resolveCodeEngine` hands a model to. An engine kept to its
 * saved list gets nothing added; Polar's own list, when it keeps to one, limits
 * what is added.
 */
export function withProviderModels(
    sources: readonly CodeSource[],
    providers: readonly {
        provider: string;
        models: readonly (ListedModel & FactSource)[];
    }[],
    policies: ReadonlyMap<string, EnginePolicy> = new Map(),
    polarPolicy: EnginePolicy | null = null
): CodeSource[] {
    const keepsTo = (policy: EnginePolicy | null | undefined, provider: string) =>
        policy?.modelPolicy === "required" &&
        policy.models.some((entry) => entry.provider === provider);
    const polarKeeps = polarPolicy?.modelPolicy === "required" && polarPolicy.models.length > 0;
    return sources.map((source) => {
        const own = source.polarProvider
            ? providers.find((entry) => entry.provider === source.polarProvider)
            : null;
        const engine = source.engines[0];
        const provider = engine ? core.agentCliById(engine)?.model?.provider : undefined;
        if (!own || !engine || !provider || keepsTo(policies.get(engine), provider)) return source;
        const offered = new Set(source.models.map((model) => model.model));
        const extra = own.models
            .filter((model) => !offered.has(model.model))
            .filter(
                (model) =>
                    !polarKeeps ||
                    polarPolicy.models.some(
                        (entry) => entry.provider === model.provider && entry.model === model.model
                    )
            )
            .map((model) => ({
                provider,
                model: model.model,
                name: model.name,
                facts: modelFacts(model)
            }));
        return extra.length > 0 ? { ...source, models: [...source.models, ...extra] } : source;
    });
}

/** Who made a model: the vendor before the slash of an aggregator's id
 *  (`anthropic/claude-opus`), else the provider that serves it. */
export const modelMaker = (model: CodeSourceModel): string => {
    const slash = model.model?.indexOf("/") ?? -1;
    return slash > 0 ? model.model!.slice(0, slash) : model.provider;
};

/**
 * Whether the source is the model's maker's own. A vendor's plan, key or tool
 * (every source but a Polar one) serves its maker's models; a Polar provider is
 * the maker's own when its provider is a vendor with a key rule (Anthropic,
 * OpenAI, Google) or the model's id starts with the provider's name. An
 * aggregator serving `anthropic/...` is not.
 */
export function isFirstParty(source: CodeSource, model: CodeSourceModel): boolean {
    if (!model.model || model.model.includes("/")) return false;
    if (source.kind !== "polar") return model.provider !== "";
    const provider = source.polarProvider ?? "";
    return Object.values(POLAR_PROVIDER_OF).includes(provider) || model.model.startsWith(provider);
}

/** What a session start receives, resolved from a source and a model. */
export interface ResolvedEngine {
    /** A coding tool's id, or `POLAR_RUNTIME` for an answer from Polar itself. */
    readonly cli: string;
    readonly accountId: string | null;
    readonly useMachineLogin: boolean;
    /** The model to hand it, or null for the account's default. */
    readonly modelChoice: {
        provider: string;
        model: string;
        payer: "own" | "instance" | null;
    } | null;
}

/**
 * (source, model) -> engine. A Polar source answers in Polar unless the task
 * needs a session (an issue, a skill, files, one of the person's agents), then
 * runs on OpenCode with that key; a model is required there. Every other
 * source runs on its first engine, with the model only where that engine
 * takes one. Null when nothing can run the pick.
 */
export function resolveCodeEngine(
    source: Pick<
        CodeSource,
        "key" | "engines" | "accountId" | "machine" | "payer" | "polarProvider"
    >,
    model: { provider: string; model: string | null } | null,
    { needsSession }: { needsSession: boolean }
): ResolvedEngine | null {
    if (isPolarSource(source.key)) {
        const engine = needsSession ? POLAR_KEYS_ENGINE : POLAR_RUNTIME;
        if (!source.engines.includes(engine)) return null;
        if (needsSession && !model?.model) return null;
        return {
            cli: engine,
            accountId: null,
            useMachineLogin: false,
            modelChoice: model?.model
                ? {
                      provider: source.polarProvider ?? model.provider,
                      model: model.model,
                      payer: source.payer
                  }
                : null
        };
    }
    const engine = source.engines[0];
    if (!engine) return null;
    const provider = core.agentCliById(engine)?.model?.provider ?? null;
    return {
        cli: engine,
        accountId: source.accountId,
        useMachineLogin: source.machine,
        modelChoice:
            model?.model && provider && model.provider === provider
                ? { provider, model: model.model, payer: null }
                : null
    };
}

/** A pick as the composer sends and keeps it. `model` null is the source's
 *  default; source "polar:auto" with no model is Polar's Automatic. */
export const codePickSchema = z.object({
    source: z.string().trim().min(1).max(120),
    provider: z.string().trim().max(64).default(""),
    model: z.string().trim().min(1).max(200).nullable().default(null)
});
export type CodePick = z.infer<typeof codePickSchema>;

/** Polar's Automatic: the chat picks the model per message. */
export const AUTOMATIC_PICK: CodePick = {
    source: polarSourceKey("auto"),
    provider: "auto",
    model: null
};
export const isAutomaticPick = (pick: CodePick | null) => pick?.source === AUTOMATIC_PICK.source;

/** Where Code keeps the last pick, beside the old agent key. */
export const CODE_PICK_STORAGE_KEY = "polar.code.pick";

/** A stored pick, read back; null when absent or not one. */
export function readStoredPick(raw: string | null): CodePick | null {
    if (!raw) return null;
    try {
        const parsed = codePickSchema.safeParse(JSON.parse(raw));
        return parsed.success ? parsed.data : null;
    } catch {
        return null;
    }
}

/** One of the person's own agents, as a persona over the picked model. */
export interface CodePersona {
    readonly id: string;
    readonly name: string;
    readonly description: string;
    /** The pick the agent was set up with, when there is one. */
    readonly pick: CodePick | null;
}

/** The source an engine and account (an agent's saved work) meant. */
export function sourceForWork(
    sources: readonly CodeSource[],
    engine: string,
    account: string | null
): CodeSource | null {
    if (account === "machine")
        return sources.find((source) => source.key === machineSourceKey(engine)) ?? null;
    if (account) {
        const exact = sources.find((source) => source.key === accountSourceKey(account));
        if (exact) return exact;
    }
    const usable = (source: CodeSource) => source.engines[0] === engine && source.kind !== "polar";
    return (
        sources.find((source) => usable(source) && source.readiness === "ready") ??
        sources.find(usable) ??
        null
    );
}

/**
 * A pick kept before Code was model-first ("polar", "tool:<cli>",
 * "agent:<id>", or the older "<cli>:<account>"), as a source and model.
 * Polar is Automatic; a tool is its first usable source; an agent is the
 * persona plus the source it was set up with. Null when nothing matches,
 * which leaves the composer on its default rather than on a wrong source.
 */
export function migrateStoredAgent(
    stored: string,
    sources: readonly CodeSource[],
    personas: readonly CodePersona[]
): { pick: CodePick | null; persona: string | null } {
    if (!stored || stored === POLAR_RUNTIME)
        return { pick: stored ? AUTOMATIC_PICK : null, persona: null };
    if (stored.startsWith("agent:")) {
        const persona =
            personas.find((entry) => entry.id === stored.slice("agent:".length)) ?? null;
        return { pick: persona?.pick ?? null, persona: persona?.id ?? null };
    }
    const [engine = "", account = null] = (
        stored.startsWith("tool:") ? stored.slice("tool:".length) : stored
    ).split(":");
    const source = sourceForWork(sources, engine, account);
    return {
        pick: source
            ? { source: source.key, provider: source.models[0]?.provider ?? "", model: null }
            : null,
        persona: null
    };
}
