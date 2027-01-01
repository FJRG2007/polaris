"use client";

/**
 * ModelSelector: provider and model, who pays, and how hard it thinks. The menu
 * itself is `model-picker-menu.tsx`, which Code's picker opens too.
 *
 * Ported from AI Elements (github.com/vercel/ai-elements,
 * packages/elements/src/model-selector.tsx at ca8be60), Apache-2.0 - see the
 * LICENSE beside this file. Changed: built on the Polaris dropdown menu (a
 * portal with collision handling) instead of a dialog with a command list,
 * with the intelligence and payer sections Polar needs, and only the models
 * the server says this person can use - it never offers one of its own.
 *
 * A search field sits on top: a long list of models is found by a name half
 * remembered, so the match is fuzzy (Fuse) over the model's name, its id and
 * its provider, and what survives keeps its provider heading.
 *
 * "Automatic" sits above every provider: Polar picks the model per message.
 */

import { LimitsLeft } from "@/components/polar/access/limits-left";
import * as core from "@polaris/core";
import Fuse, { type FuseResult } from "fuse.js";
import { modelFacts } from "@/lib/polar/model-facts";
import { distinctNames } from "@/lib/agents/model-names";
import { useCallback, useMemo, type ReactNode } from "react";
import type { RouteAliasEntry } from "@/lib/polar/routing";
import type { NamespaceTranslator } from "@/lib/i18n/types";
import { cleanModelId, isModelId } from "@/lib/polar/model-id";
import type { SourceProblem } from "@/lib/polar/source-problems";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { hasIntegrationLogo, IntegrationLogo } from "@/components/logos";
import { applyOrder, favoriteKey, polarSourceKey } from "@/lib/polar/picker-order";
import { usePickerPrefs } from "@/components/polar/elements/use-picker-prefs";
import { SheetMenuItem, SheetMenuLabel } from "@/components/polar/elements/sheet-menu";
import { isChatgptPlanProvider, isClaudePlanProvider } from "@/lib/polar/chatgpt-plan/accounts";
import {
    ModelPickerMenu,
    type PickerGroup,
    type PickerPanel,
    type PickerRow
} from "@/components/polar/elements/model-picker-menu";
import {
    automaticChoice,
    isAutomatic,
    withoutKeyOwner,
    ZEN_FREE_SLUG,
    type ModelChoice,
    type Payer
} from "@/lib/polar/shared";

type Words = NamespaceTranslator<"polar">;

export interface ModelSelectorProvider {
    provider: string;
    name: string;
    /** A line shown under the provider's name. */
    note?: string;
    payers: Payer[];
    /** Whether a model id typed by hand reaches it as is. */
    typedModels?: boolean;
    /** Amazon Bedrock: the account's own model list could not be read. */
    listUnreadable?: boolean;
    models: Array<{
        provider: string;
        model: string;
        name: string;
        reasoning: boolean;
        attachment?: boolean;
        inputs?: string[];
        contextTokens?: number;
        providerContextTokens?: number | null;
        costInput?: number | null;
        costOutput?: number | null;
        releaseDate?: string | null;
    }>;
}

/** The first model on offer, for an agent that needs one and has none yet. */
export function firstModel(providers: readonly ModelSelectorProvider[] | null): ModelChoice | null {
    const provider = providers?.find((entry) => entry.models.length > 0);
    const model = provider?.models[0];
    return model
        ? {
              kind: "language",
              provider: model.provider,
              model: model.model,
              intelligence: "balanced",
              payer: null
          }
        : null;
}

type ModelEntry = ModelSelectorProvider["models"][number] & {
    providerName: string;
    providerAliases: readonly string[];
};

/** What people call a provider besides its name in the list: searching "aws"
 *  finds Amazon Bedrock, "gcp" finds Vertex, "microsoft" finds Azure. */
const PROVIDER_ALIASES: Readonly<Record<string, readonly string[]>> = {
    "amazon-bedrock": ["aws", "amazon web services", "amazon"],
    "google-vertex": ["gcp", "google cloud", "vertex"],
    azure: ["microsoft", "azure openai"],
    google: ["gemini", "google ai studio"],
    xai: ["grok"],
    openai: ["chatgpt"],
    anthropic: ["claude"]
};

/** The other names `provider` answers to in a search. */
export function providerAliases(provider: string): readonly string[] {
    return PROVIDER_ALIASES[provider] ?? [];
}

/** How loose a match may be: enough for a typo or a dropped letter, not so
 *  loose that every model answers every query. */
const FUSE_THRESHOLD = 0.35;

/** A cloud that serves other makers' models under its own name: the maker its
 *  own models carry. Every other provider is the maker of what it lists. */
const MAKER_OF_HOST: Record<string, string> = {
    "amazon-bedrock": "amazon",
    "google-vertex": "google",
    azure: "microsoft"
};

/** Cross-region inference prefixes a Bedrock or Vertex id may start with. */
const REGION_PREFIX = /^(?:global|us|eu|apac|jp|au|ca|us-gov)\./;

/** Model families whose ids carry no vendor, and who makes them. */
const FAMILY_MAKER: ReadonlyArray<[RegExp, string]> = [
    [/^claude/, "anthropic"],
    [/^(?:gpt|o\d|chatgpt|codex|dall-e|whisper|tts-)/, "openai"],
    [/^(?:gemini|gemma|imagen|veo)/, "google"],
    [/^grok/, "xai"],
    [/^(?:mistral|mixtral|codestral|magistral|devstral|ministral|pixtral)/, "mistral"],
    [/^llama/, "meta"],
    [/^deepseek/, "deepseek"],
    [/^(?:qwen|qwq)/, "alibaba"],
    [/^(?:ergo|nova|titan)/, "amazon"],
    [/^command/, "cohere"],
    [/^kimi/, "moonshotai"],
    [/^glm/, "zai"],
    [/^minimax/, "minimax"]
];

/**
 * Who made `model`: the vendor its id names ("amazon.ergo-1.0",
 * "anthropic/claude-opus-5-5", "eu.anthropic.claude-...") or the family its
 * name belongs to ("claude-opus-5-5" is Anthropic's); null when neither says.
 */
export function modelMaker(model: string): string | null {
    const id = model.toLowerCase().replace(REGION_PREFIX, "");
    // A dot after a dash or a family name is a version ("gpt-5.5", "glm-5.2").
    const vendor = /^([^/]+)\//.exec(id) ?? /^([a-z][a-z0-9]*)\.[a-z]/.exec(id);
    if (vendor) return vendor[1]!;
    return FAMILY_MAKER.find(([family]) => family.test(id))?.[1] ?? null;
}

/** Whether `provider` is the maker's own way to `model`: Amazon Bedrock for an
 *  Amazon model, Anthropic for Claude, never a reseller of either. */
export function isOfficialProvider(provider: string, model: string): boolean {
    const maker = modelMaker(model);
    if (!maker) return false;
    const own = MAKER_OF_HOST[provider] ?? provider;
    return own === maker || own.startsWith(`${maker}-`);
}

/** How much worse than the best match an official one may score and still be
 *  put first: close enough to be the same model, not a stray fuzzy hit. */
const OFFICIAL_SLACK = 0.1;

/**
 * Every entry that matches `term`, best first. Each word may match a different
 * field, so "kitani unce" finds Kitani's "...-uncensored" model: a model counts
 * when every word matches one of its fields, scored by its worst word, and the
 * whole phrase matching one field ("claude opus") scores as it always did.
 */
function findModels(index: Fuse<ModelEntry>, term: string): FuseResult<ModelEntry>[] {
    const words = term.split(/\s+/).filter(Boolean);
    const phrase = index.search(term);
    if (words.length < 2) return phrase;
    const best = new Map<number, FuseResult<ModelEntry>>(
        phrase.map((result) => [result.refIndex, result])
    );
    const perWord = words.map(
        (word) => new Map(index.search(word).map((result) => [result.refIndex, result]))
    );
    for (const [ref, first] of perWord[0] ?? []) {
        let worst = first.score ?? 1;
        for (const hits of perWord.slice(1)) {
            const hit = hits.get(ref);
            if (!hit) {
                worst = Number.POSITIVE_INFINITY;
                break;
            }
            worst = Math.max(worst, hit.score ?? 1);
        }
        if (!Number.isFinite(worst)) continue;
        const held = best.get(ref);
        if (!held || (held.score ?? 1) > worst) best.set(ref, { ...first, score: worst });
    }
    return [...best.values()].sort((a, b) => (a.score ?? 1) - (b.score ?? 1));
}

/**
 * The providers with only the models that match `query`, best match first
 * within each provider. Everything, in the providers' own order, when the
 * query is blank. While searching, the providers are ranked: the one that
 * makes a matching model first (searching "ergo" puts Amazon Bedrock above a
 * reseller of Amazon's model), then the one whose best match is closest. A
 * provider's own name matches too, so "bedrock" lists Bedrock's models, and
 * so does a name people use for it ("aws").
 */
export function searchModels(
    providers: ModelSelectorProvider[],
    index: Fuse<ModelEntry>,
    query: string
): ModelSelectorProvider[] {
    const term = query.trim();
    if (!term) return providers;
    const ranked = rankModels(providers, index, term);
    const exact = providers.flatMap((entry) => {
        const hits = entry.models.filter((model) => isModelId(term, model.provider, model.model));
        return hits.length > 0 ? [{ ...entry, models: hits }] : [];
    });
    if (exact.length === 0) return ranked;
    // The pasted id's own model first, then whatever else the words match.
    const first = exact.map((hit) => {
        const taken = new Set(hit.models.map((model) => model.model));
        const others = ranked.find((entry) => entry.provider === hit.provider)?.models ?? [];
        return {
            ...hit,
            models: [...hit.models, ...others.filter((model) => !taken.has(model.model))]
        };
    });
    return [
        ...first,
        ...ranked.filter((entry) => !exact.some((hit) => hit.provider === entry.provider))
    ];
}

/** The fuzzy half of `searchModels`: providers ranked, models best first. */
function rankModels(
    providers: ModelSelectorProvider[],
    index: Fuse<ModelEntry>,
    term: string
): ModelSelectorProvider[] {
    const found = findModels(index, term);
    const top = found.reduce((low, result) => Math.min(low, result.score ?? 1), 1);
    const order = new Map(providers.map((entry, position) => [entry.provider, position]));
    return providers
        .map((entry) => {
            const mine = found.filter((result) => result.item.provider === entry.provider);
            return {
                entry: {
                    ...entry,
                    models: mine.map(
                        ({ item: { providerName: _name, providerAliases: _aliases, ...model } }) =>
                            model
                    )
                },
                official: mine.some(
                    (result) =>
                        (result.score ?? 1) <= top + OFFICIAL_SLACK &&
                        isOfficialProvider(entry.provider, result.item.model)
                ),
                best: mine.reduce((low, result) => Math.min(low, result.score ?? 1), 1)
            };
        })
        .filter((ranked) => ranked.entry.models.length > 0)
        .sort(
            (a, b) =>
                Number(b.official) - Number(a.official) ||
                a.best - b.best ||
                (order.get(a.entry.provider) ?? 0) - (order.get(b.entry.provider) ?? 0)
        )
        .map((ranked) => ranked.entry);
}

export function modelIndex(providers: ModelSelectorProvider[]): Fuse<ModelEntry> {
    return new Fuse(
        providers.flatMap((entry) =>
            entry.models.map((model) => ({
                ...model,
                providerName: entry.name,
                providerAliases: providerAliases(entry.provider)
            }))
        ),
        {
            keys: ["name", "model", "providerName", "provider", "providerAliases"],
            threshold: FUSE_THRESHOLD,
            ignoreLocation: true,
            includeScore: true
        }
    );
}

/** The picker's button on the composer's tool row; Code's agent picker wears it too. */
export const MODEL_TRIGGER =
    "inline-flex h-7 min-w-0 max-w-[60%] items-center gap-1.5 rounded-md px-2 text-xs text-muted-foreground hover:bg-card-hover hover:text-foreground [@media(pointer:coarse)]:h-11";

/** How hard the picked model thinks, offered inside the picker's own menu
 *  instead of as a second button. */
export interface ModelEffort<T extends string = string> {
    /** The steps the picked model offers, ascending. */
    readonly levels: readonly T[];
    readonly value: T | null;
    readonly onChange: (level: T) => void;
    readonly labelOf: (level: T) => string;
    /** The step suggested for most work, badged as such. */
    readonly recommended?: T;
}

/** The effort steps as a panel of the picker's menu. */
export function effortPanel(effort: ModelEffort | null, t: Words): PickerPanel[] {
    if (!effort) return [];
    const top = effort.levels.length > 2 ? effort.levels.at(-1) : undefined;
    return [
        {
            key: "effort",
            title: t("effort.title"),
            intro: t("effort.intro"),
            current: effort.value === null ? t("effort.default") : effort.labelOf(effort.value),
            options: effort.levels.map((level) => ({
                key: level,
                label: effort.labelOf(level),
                badge:
                    level === effort.recommended
                        ? { text: t("effort.recommended"), tone: "primary" }
                        : level === top
                          ? { text: t("effort.moreUsage"), tone: "warning" }
                          : undefined,
                picked: level === effort.value,
                onPick: () => effort.onChange(level)
            }))
        }
    ];
}

/** Standard or fast, as a panel of the picker's menu. The price is said where
 *  the choice is made. */
export function speedPanel(speed: ModelSpeed | null, t: Words): PickerPanel[] {
    if (!speed) return [];
    return [
        {
            key: "speed",
            title: t("speed.title"),
            intro: t("speed.intro"),
            current: t(speed.fast ? "speed.fast" : "speed.standard"),
            options: [false, true].map((fast) => ({
                key: fast ? "fast" : "standard",
                label: t(fast ? "speed.fast" : "speed.standard"),
                badge: fast ? { text: t("speed.dearer"), tone: "warning" as const } : undefined,
                picked: fast === speed.fast,
                onPick: () => speed.onChange(fast)
            }))
        }
    ];
}

export interface ModelSpeed {
    readonly fast: boolean;
    readonly onChange: (fast: boolean) => void;
}

/** What the picker calls a routing alias: a strategy in the reader's words,
 *  a profile by its own name. */
export function routeAliasLabel(alias: RouteAliasEntry, t: NamespaceTranslator<"polar">): string {
    if (alias.kind === "strategy" && alias.strategy)
        return t(`gatewayRouting.picker.strategies.${alias.strategy}`);
    if (alias.kind === "profile")
        return t("gatewayRouting.picker.profile", { name: alias.name ?? alias.id });
    return t("picker.automatic");
}

/** The most providers a typed model id is offered with. */
const TYPED_PROVIDERS = 5;

interface ChatRow extends PickerRow {
    readonly provider: string;
}

/** A chat provider as the picker's menu lists it. */
function chatGroup(entry: ModelSelectorProvider, t: Words): PickerGroup<ChatRow> {
    const source = polarSourceKey(entry.provider);
    const free = entry.provider === ZEN_FREE_SLUG;
    const note = free
        ? t("picker.zenFreeNote")
        : (entry.note ?? (entry.listUnreadable ? t("picker.bedrockListUnreadable") : null));
    return {
        key: source,
        title: free ? t("picker.zenFree") : entry.name,
        detail: !free && entry.payers[0] === "instance" ? t("picker.instance") : null,
        mark: (className) => (
            <IntegrationLogo slug={entry.provider} name={entry.name} className={className} />
        ),
        notes: note ? [note] : [],
        included: isChatgptPlanProvider(entry.provider) || isClaudePlanProvider(entry.provider),
        models: entry.models.map((option) => ({
            source,
            provider: option.provider,
            model: option.model,
            name: option.name,
            facts: modelFacts(option),
            mark: () => (
                <IntegrationLogo
                    slug={makerLogo(option.model) ?? option.provider}
                    name={entry.name}
                    className="size-3.5 shrink-0"
                />
            )
        }))
    };
}

/** The mark of who made a model, where its id says and the mark is known. */
export function makerLogo(id: string): string | null {
    const maker = modelMaker(id);
    return maker && hasIntegrationLogo(maker) ? maker : null;
}

export function ModelSelector({
    providers: given,
    routes = [],
    choice,
    onChoice,
    open,
    onOpenChange,
    forCode = false,
    triggerClassName,
    triggerLabel,
    triggerContent,
    effort = null,
    focus = null,
    onFocusClear,
    problems = null,
    loading = false
}: {
    providers: ModelSelectorProvider[];
    /** The list is still on its way: the choice is named, never "no model". */
    loading?: boolean;
    /** Sources that are connected but listed nothing, with why. */
    problems?: readonly SourceProblem[] | null;
    /** The routing aliases offered under Automatic (`auto:fast`, a profile). */
    routes?: readonly RouteAliasEntry[];
    choice: ModelChoice | null;
    onChoice: (choice: ModelChoice) => void;
    /** Opened from outside as well as by its own button, when given. */
    open?: boolean;
    onOpenChange?: (open: boolean) => void;
    /** For an agent session: no Automatic, which only a chat turn has. */
    forCode?: boolean;
    /** Replaces the composer's trigger look, for a picker that is a form field
     *  (Polar's routing settings) rather than a chip on the tool row. */
    triggerClassName?: string;
    /** The field's name for assistive tech, when it sits under a label. */
    triggerLabel?: string;
    /** What the button says instead of the chosen model ("Change"), for a
     *  picker beside a row that already names the model. */
    triggerContent?: ReactNode;
    /** The picked model's effort steps; none for a model that does not reason. */
    effort?: ModelEffort | null;
    /** Show only this provider's models (a providers table's Test), until
     *  `onFocusClear`. Ignored when the list offers that provider nothing. */
    focus?: string | null;
    onFocusClear?: () => void;
}) {
    const t = useTranslations("polar");
    const { prefs } = usePickerPrefs();
    // The person's own order, in the list and in the search results alike.
    const providers = useMemo(
        () =>
            applyOrder(given, (entry) => polarSourceKey(entry.provider), prefs.order).map(
                (entry) => ({ ...entry, models: distinctNames(entry.models) })
            ),
        [given, prefs.order]
    );
    const provider = providers.find((entry) => entry.provider === choice?.provider);
    const model = provider?.models.find((entry) => entry.model === choice?.model);
    const automatic = isAutomatic(choice);
    const route = automatic
        ? routes.find((entry) => entry.id === choice?.model.toLowerCase())
        : undefined;
    // A model typed by hand is not in any list: its id is its name.
    const label = automatic
        ? route
            ? routeAliasLabel(route, t)
            : t("picker.automatic")
        : (model?.name ??
          (choice?.model && (provider || loading)
              ? choice.model
              : t(loading ? "picker.automatic" : "picker.none")));
    const focusedEntry = focus ? providers.find((entry) => entry.provider === focus) : undefined;
    const focused = useMemo(
        () => (focusedEntry ? [focusedEntry] : providers),
        [focusedEntry, providers]
    );
    const index = useMemo(() => modelIndex(focused), [focused]);
    const groupOf = useCallback((entry: ModelSelectorProvider) => chatGroup(entry, t), [t]);
    const groups = useMemo(() => focused.map(groupOf), [focused, groupOf]);
    const find = useCallback(
        (query: string) => searchModels(focused, index, query).map(groupOf),
        [focused, index, groupOf]
    );
    const pick = (from: string, id: string) =>
        onChoice({
            kind: "language",
            provider: from,
            model: id,
            intelligence: choice?.intelligence ?? "balanced",
            payer: null
        });
    const payers =
        automatic || provider?.provider === ZEN_FREE_SLUG ? [] : (provider?.payers ?? []);
    const paying = choice?.payer ?? payers[0];
    const panels: PickerPanel[] = [
        ...effortPanel(effort, t),
        ...(choice && payers.length > 1 && paying
            ? [
                  {
                      key: "payer",
                      title: t("picker.payer"),
                      current: t(`picker.${paying}`),
                      options: payers.map((payer) => ({
                          key: payer,
                          label: t(`picker.${payer}`),
                          picked: payer === paying,
                          onPick: () => onChoice({ ...withoutKeyOwner(choice), payer })
                      }))
                  }
              ]
            : [])
    ];
    /** A model id nobody lists, sent as it is to a provider that takes one. */
    const typed = (query: string): ReactNode => {
        const id = cleanModelId(query);
        if (!core.SAFE_MODEL_ID.test(id)) return null;
        if (
            focused.some((entry) =>
                entry.models.some((row) => isModelId(query, row.provider, row.model))
            )
        )
            return null;
        const takers = focused.filter((entry) => entry.typedModels).slice(0, TYPED_PROVIDERS);
        if (takers.length === 0) return null;
        return (
            <div data-typed-model>
                <SheetMenuLabel>{t("picker.typed")}</SheetMenuLabel>
                {takers.map((entry) => (
                    <SheetMenuItem key={entry.provider} onSelect={() => pick(entry.provider, id)}>
                        <IntegrationLogo
                            slug={entry.provider}
                            name={entry.name}
                            className="size-3.5 shrink-0"
                        />
                        <span className="min-w-0 truncate" title={id}>
                            {t("picker.useTyped", { model: id })}
                        </span>
                        <span className="min-w-0 shrink truncate text-xs text-muted-foreground">
                            {entry.name}
                        </span>
                    </SheetMenuItem>
                ))}
            </div>
        );
    };
    return (
        <ModelPickerMenu
            note={<LimitsLeft />}
            title={t("code.model")}
            open={open}
            onOpenChange={onOpenChange}
            groups={groups}
            find={find}
            picked={
                choice && !automatic
                    ? favoriteKey(polarSourceKey(choice.provider), choice.model)
                    : null
            }
            onPick={(row) => pick(row.provider, row.model ?? "")}
            extra={typed}
            problems={problems}
            panels={panels}
            only={focusedEntry ? { name: focusedEntry.name, onClear: onFocusClear } : null}
            automatic={
                forCode || providers.length === 0
                    ? null
                    : {
                          picked: automatic && !route,
                          hint: t("picker.automaticHint"),
                          onPick: () => onChoice(automaticChoice(choice?.intelligence)),
                          routes: routes.map((entry) => ({
                              key: entry.id,
                              label: routeAliasLabel(entry, t),
                              picked: route?.id === entry.id,
                              onPick: () =>
                                  onChoice({
                                      ...automaticChoice(choice?.intelligence),
                                      model: entry.id
                                  })
                          }))
                      }
            }
            trigger={
                <button
                    type="button"
                    title={triggerClassName ? label : t("picker.title")}
                    aria-label={triggerLabel ? `${triggerLabel}: ${label}` : undefined}
                    className={triggerClassName ?? MODEL_TRIGGER}
                >
                    {!triggerContent && provider && !automatic ? (
                        <IntegrationLogo
                            slug={provider.provider}
                            name={provider.name}
                            className="size-3.5 shrink-0"
                        />
                    ) : null}
                    {triggerContent ?? (
                        <span className="min-w-0 truncate text-foreground">{label}</span>
                    )}
                </button>
            }
        />
    );
}
