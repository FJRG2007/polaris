"use client";

/**
 * ModelSelector: provider and model, who pays, and how hard it thinks (an
 * Effort submenu, for a model that offers one).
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

import Fuse, { type FuseResult } from "fuse.js";
import Link from "next/link";
import { MARKETPLACE_PATH } from "@/lib/marketplace/address";
import { ArrowDownUp, Check, History, Shuffle } from "lucide-react";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { IntegrationLogo } from "@/components/logos";
import { isModelId } from "@/lib/polar/model-id";
import { distinctNames } from "@/lib/agents/model-names";
import {
    DropdownMenu,
    DropdownMenuContent,
    DropdownMenuItem,
    DropdownMenuLabel,
    DropdownMenuSeparator,
    DropdownMenuSub,
    DropdownMenuSubContent,
    DropdownMenuSubTrigger,
    DropdownMenuTrigger,
    MenuSearch
} from "@polaris/ui";
import { SheetMenuItem } from "@/components/polar/elements/sheet-menu";
import { SourceProblemNotes } from "@/components/polar/elements/source-problem-notes";
import type { SourceProblem } from "@/lib/polar/source-problems";
import { useTranslations } from "@/components/i18n/i18n-provider";
import type { NamespaceTranslator } from "@/lib/i18n/types";
import type { RouteAliasEntry } from "@/lib/polar/routing";
import { CLAUDE_PLAN_PROVIDER, isChatgptPlanProvider, isClaudePlanProvider } from "@/lib/polar/chatgpt-plan/accounts";
import { applyOrder, polarSourceKey } from "@/lib/polar/picker-order";
import { usePickerPrefs } from "@/components/polar/elements/use-picker-prefs";
import { SourceOrderList } from "@/components/polar/elements/source-order";
import {
    automaticChoice,
    isAutomatic,
    withoutKeyOwner,
    ZEN_FREE_SLUG,
    type ModelChoice,
    type Payer
} from "@/lib/polar/shared";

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
    }>;
}

/** The mark a provider draws: the free tier is OpenCode Zen's. */
function logoSlug(provider: string): string {
    if (isChatgptPlanProvider(provider)) return "openai";
    // Every Claude account draws the one Claude mark.
    if (isClaudePlanProvider(provider)) return CLAUDE_PLAN_PROVIDER;
    return provider === ZEN_FREE_SLUG ? "opencode" : provider;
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
    [/^kimi/, "moonshotai"]
];

/**
 * Who made `model`: the vendor its id names ("amazon.ergo-1.0",
 * "anthropic/claude-opus-5-5", "eu.anthropic.claude-...") or the family its
 * name belongs to ("claude-opus-5-5" is Anthropic's); null when neither says.
 */
export function modelMaker(model: string): string | null {
    const id = model.toLowerCase().replace(REGION_PREFIX, "");
    const cut = id.search(/[./]/);
    if (cut > 0) return id.slice(0, cut);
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
        return { ...hit, models: [...hit.models, ...others.filter((model) => !taken.has(model.model))] };
    });
    return [...first, ...ranked.filter((entry) => !exact.some((hit) => hit.provider === entry.provider))];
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
/** Model rows drawn at first, and added each time the end of the list comes
 *  into view: a catalog of every provider is thousands of rows, and a menu
 *  only ever shows a screenful of them. */
export const MODELS_PAGE = 60;

/** The providers, cut to the first `limit` models in their order. */
export function firstModels<T extends { models: readonly unknown[] }>(
    providers: readonly T[],
    limit: number
): { shown: T[]; more: boolean } {
    const shown: T[] = [];
    let left = limit;
    for (const entry of providers) {
        if (left <= 0) return { shown, more: true };
        if (entry.models.length <= left) {
            shown.push(entry);
            left -= entry.models.length;
        } else {
            shown.push({ ...entry, models: entry.models.slice(0, left) });
            return { shown, more: true };
        }
    }
    return { shown, more: false };
}

/** The foot of the list: draws the next page once it comes near the view, and
 *  stays an item for whoever moves with the keyboard. */
export function MoreModels({ onMore, label }: { onMore: () => void; label: string }) {
    const ref = useRef<HTMLDivElement | null>(null);
    const latest = useRef(onMore);
    latest.current = onMore;
    useEffect(() => {
        const node = ref.current;
        if (!node || typeof IntersectionObserver === "undefined") return;
        const observer = new IntersectionObserver(
            (entries) => {
                if (entries.some((entry) => entry.isIntersecting)) latest.current();
            },
            { rootMargin: "200px 0px" }
        );
        observer.observe(node);
        return () => observer.disconnect();
    }, []);
    return (
        <div ref={ref}>
            <SheetMenuItem
                onSelect={(event) => {
                    // Stays open: the next rows land right here.
                    event.preventDefault();
                    onMore();
                }}
                className="justify-center text-xs text-muted-foreground"
            >
                {label}
            </SheetMenuItem>
        </div>
    );
}

export const MODEL_TRIGGER =
    "inline-flex h-7 min-w-0 max-w-[60%] items-center gap-1.5 rounded-md px-2 text-xs text-muted-foreground hover:bg-card-hover hover:text-foreground [@media(pointer:coarse)]:h-11";

function Mark({ on }: { on: boolean }) {
    return (
        <Check
            className={on ? "ms-auto h-3.5 w-3.5 text-primary" : "ms-auto h-3.5 w-3.5 opacity-0"}
        />
    );
}

/** How hard the picked model thinks, offered inside the picker as a submenu
 *  (as Claude's own model menu does) instead of as a second button. */
export interface ModelEffort<T extends string = string> {
    /** The steps the picked model offers, ascending. */
    readonly levels: readonly T[];
    readonly value: T | null;
    readonly onChange: (level: T) => void;
    readonly labelOf: (level: T) => string;
    /** The step suggested for most work, badged as such. */
    readonly recommended?: T;
}

function EffortSubmenu<T extends string>({ effort }: { effort: ModelEffort<T> }) {
    const t = useTranslations("polar");
    const top = effort.levels.length > 2 ? effort.levels.at(-1) : undefined;
    const current = effort.value === null ? t("effort.default") : effort.labelOf(effort.value);
    return (
        <DropdownMenuSub>
            <DropdownMenuSubTrigger>
                <span className="min-w-0 flex-1 truncate">{t("effort.title")}</span>
                <span className="min-w-0 truncate text-xs text-muted-foreground" title={current}>
                    {current}
                </span>
            </DropdownMenuSubTrigger>
            <DropdownMenuSubContent className="w-64 max-w-[calc(100vw-2rem)]">
                <p className="px-2 pt-1.5 pb-2 text-xs text-muted-foreground">
                    {t("effort.intro")}
                </p>
                {effort.levels.map((level) => (
                    <DropdownMenuItem
                        key={level}
                        role="menuitemradio"
                        aria-checked={level === effort.value}
                        onSelect={() => effort.onChange(level)}
                    >
                        <span className="min-w-0 truncate" title={effort.labelOf(level)}>
                            {effort.labelOf(level)}
                        </span>
                        {level === effort.recommended ? (
                            <span className="shrink-0 rounded bg-primary/10 px-1.5 py-0.5 text-[10px] text-primary">
                                {t("effort.recommended")}
                            </span>
                        ) : level === top ? (
                            <span className="shrink-0 rounded bg-warning-soft px-1.5 py-0.5 text-[10px] text-warning">
                                {t("effort.moreUsage")}
                            </span>
                        ) : null}
                        <Mark on={level === effort.value} />
                    </DropdownMenuItem>
                ))}
            </DropdownMenuSubContent>
        </DropdownMenuSub>
    );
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
    problems = null
}: {
    providers: ModelSelectorProvider[];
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
    const { prefs, setOrder } = usePickerPrefs();
    const [ordering, setOrdering] = useState(false);
    // The person's own order, in the list and in the search results alike.
    const providers = useMemo(
        () =>
            applyOrder(given, (entry) => polarSourceKey(entry.provider), prefs.order).map(
                (entry) => ({ ...entry, models: distinctNames(entry.models) })
            ),
        [given, prefs.order]
    );
    const recent = useMemo(
        () =>
            prefs.recent.flatMap((pick) => {
                const owner = providers.find(
                    (entry) => polarSourceKey(entry.provider) === pick.source
                );
                const found = owner?.models.find((model) => model.model === pick.model);
                return owner && found ? [{ owner, model: found }] : [];
            }),
        [prefs.recent, providers]
    );
    const provider = providers.find((entry) => entry.provider === choice?.provider);
    const model = provider?.models.find((entry) => entry.model === choice?.model);
    const automatic = isAutomatic(choice);
    const route = automatic
        ? routes.find((entry) => entry.id === choice?.model.toLowerCase())
        : undefined;
    const automaticLabel = route ? routeAliasLabel(route, t) : t("picker.automatic");
    const [query, setQuery] = useState("");
    const focusedEntry = focus ? providers.find((entry) => entry.provider === focus) : undefined;
    const focused = useMemo(
        () => (focusedEntry ? [focusedEntry] : providers),
        [focusedEntry, providers]
    );
    const index = useMemo(() => modelIndex(focused), [focused]);
    const searching = query.trim().length > 0;
    const narrowed = searching || focusedEntry !== undefined;
    const found = useMemo(() => searchModels(focused, index, query), [focused, index, query]);
    const [limit, setLimit] = useState(MODELS_PAGE);
    // A new search starts again at the top of its results.
    useEffect(() => setLimit(MODELS_PAGE), [query]);
    const { shown, more } = useMemo(() => firstModels(found, limit), [found, limit]);
    return (
        <DropdownMenu
            open={open}
            onOpenChange={(next) => {
                if (!next) {
                    setQuery("");
                    setOrdering(false);
                    setLimit(MODELS_PAGE);
                }
                onOpenChange?.(next);
            }}
        >
            <DropdownMenuTrigger asChild>
                <button
                    type="button"
                    title={
                        triggerClassName ? (model?.name ?? t("picker.title")) : t("picker.title")
                    }
                    aria-label={
                        triggerLabel
                            ? `${triggerLabel}: ${automatic ? automaticLabel : (model?.name ?? t("picker.none"))}`
                            : undefined
                    }
                    className={triggerClassName ?? MODEL_TRIGGER}
                >
                    {!triggerContent && provider && !automatic ? (
                        <IntegrationLogo
                            slug={logoSlug(provider.provider)}
                            name={provider.name}
                            className="size-3.5 shrink-0"
                        />
                    ) : null}
                    {triggerContent ?? (
                        <span className="min-w-0 truncate text-foreground">
                            {automatic ? automaticLabel : (model?.name ?? t("picker.none"))}
                        </span>
                    )}
                </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent
                align="start"
                className="max-h-[min(24rem,var(--radix-dropdown-menu-content-available-height))] w-72 overflow-y-auto overscroll-contain pt-2"
                // Escape empties a search first and closes the menu only once
                // there is nothing left to clear.
                onEscapeKeyDown={(event) => {
                    if (!query) return;
                    event.preventDefault();
                    setQuery("");
                }}
            >
                {ordering ? (
                    <>
                        <DropdownMenuLabel>{t("picker.order")}</DropdownMenuLabel>
                        <SourceOrderList
                            entries={providers.map((entry) => ({
                                key: polarSourceKey(entry.provider),
                                name: entry.name,
                                icon: (
                                    <IntegrationLogo
                                        slug={logoSlug(entry.provider)}
                                        name={entry.name}
                                        className="size-3.5 shrink-0"
                                    />
                                )
                            }))}
                            order={prefs.order}
                            onOrder={setOrder}
                        />
                        <DropdownMenuSeparator />
                        <DropdownMenuItem
                            onSelect={(event) => {
                                event.preventDefault();
                                setOrdering(false);
                            }}
                        >
                            {t("picker.orderDone")}
                        </DropdownMenuItem>
                    </>
                ) : null}
                {!ordering && providers.length > 0 ? (
                    <MenuSearch
                        value={query}
                        onChange={setQuery}
                        placeholder={t("picker.search")}
                    />
                ) : null}
                {!ordering && focusedEntry ? (
                    <div className="flex min-w-0 flex-wrap items-center justify-between gap-2 px-2 py-1.5 text-xs text-muted-foreground">
                        <span className="min-w-0 truncate" title={focusedEntry.name}>
                            {t("picker.onlyProvider", { name: focusedEntry.name })}
                        </span>
                        {onFocusClear ? (
                            <button
                                type="button"
                                className="shrink-0 rounded text-primary hover:underline"
                                onClick={(event) => {
                                    event.preventDefault();
                                    onFocusClear();
                                }}
                            >
                                {t("picker.showAll")}
                            </button>
                        ) : null}
                    </div>
                ) : null}
                {!ordering && !narrowed && recent.length > 0 ? (
                    <>
                        <DropdownMenuLabel className="flex items-center gap-1.5">
                            <History className="size-3.5 shrink-0" aria-hidden />
                            {t("picker.recent")}
                        </DropdownMenuLabel>
                        {recent.map(({ owner, model: option }) => (
                            <DropdownMenuItem
                                key={`recent-${owner.provider}-${option.model}`}
                                onSelect={() =>
                                    onChoice({
                                        kind: "language",
                                        provider: option.provider,
                                        model: option.model,
                                        intelligence: choice?.intelligence ?? "balanced",
                                        payer: null
                                    })
                                }
                            >
                                <IntegrationLogo
                                    slug={logoSlug(owner.provider)}
                                    name={owner.name}
                                    className="size-3.5 shrink-0"
                                />
                                <span
                                    className="min-w-0 truncate"
                                    title={`${option.name} - ${owner.name}`}
                                >
                                    {option.name}
                                </span>
                                <span className="shrink-0 text-xs text-muted-foreground">
                                    {owner.name}
                                </span>
                            </DropdownMenuItem>
                        ))}
                        <DropdownMenuSeparator />
                    </>
                ) : null}
                {!ordering && !searching ? <SourceProblemNotes problems={problems} /> : null}
                {!ordering && searching && found.length === 0 ? (
                    <p className="px-2 py-3 text-center text-xs text-muted-foreground">
                        {t("picker.noMatch")}
                    </p>
                ) : null}
                {!ordering && providers.length > 0 && !narrowed && !forCode ? (
                    <>
                        <DropdownMenuItem
                            onSelect={() => onChoice(automaticChoice(choice?.intelligence))}
                            className="items-start"
                        >
                            <Shuffle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-primary" />
                            <span className="flex min-w-0 flex-col">
                                <span className="truncate">{t("picker.automatic")}</span>
                                <span className="text-xs text-muted-foreground">
                                    {t("picker.automaticHint")}
                                </span>
                            </span>
                            <Mark on={automatic && !route} />
                        </DropdownMenuItem>
                        {routes.map((entry) => (
                            <DropdownMenuItem
                                key={entry.id}
                                onSelect={() =>
                                    onChoice({
                                        ...automaticChoice(choice?.intelligence),
                                        model: entry.id
                                    })
                                }
                                className="ps-7"
                            >
                                <span className="min-w-0 truncate" title={entry.id}>
                                    {routeAliasLabel(entry, t)}
                                </span>
                                <Mark on={route?.id === entry.id} />
                            </DropdownMenuItem>
                        ))}
                        <DropdownMenuSeparator />
                    </>
                ) : null}
                {(ordering ? [] : shown).map((entry) => (
                    <div key={entry.provider}>
                        <DropdownMenuLabel className="flex min-w-0 items-center gap-1.5">
                            <IntegrationLogo
                                slug={logoSlug(entry.provider)}
                                name={entry.name}
                                className="size-3.5 shrink-0"
                            />
                            <span className="min-w-0 truncate">
                                {entry.provider === ZEN_FREE_SLUG
                                    ? t("picker.zenFree")
                                    : entry.name}
                            </span>
                        </DropdownMenuLabel>
                        {entry.provider === ZEN_FREE_SLUG ? (
                            <p className="text-muted-foreground px-2 pb-1 text-xs">
                                {t("picker.zenFreeNote")}
                            </p>
                        ) : entry.note ? (
                            <p className="text-muted-foreground px-2 pb-1 text-xs">{entry.note}</p>
                        ) : entry.listUnreadable ? (
                            <p className="text-muted-foreground px-2 pb-1 text-xs">
                                {t("picker.bedrockListUnreadable")}
                            </p>
                        ) : null}
                        {entry.models.map((option) => (
                            <DropdownMenuItem
                                key={option.model}
                                onSelect={() =>
                                    onChoice({
                                        kind: "language",
                                        provider: option.provider,
                                        model: option.model,
                                        intelligence: choice?.intelligence ?? "balanced",
                                        payer: null
                                    })
                                }
                            >
                                <IntegrationLogo
                                    slug={logoSlug(option.provider)}
                                    className="size-3.5 shrink-0"
                                />
                                <span className="min-w-0 truncate" title={option.name}>
                                    {option.name}
                                </span>
                                <Mark
                                    on={
                                        option.provider === choice?.provider &&
                                        option.model === choice?.model
                                    }
                                />
                            </DropdownMenuItem>
                        ))}
                    </div>
                ))}
                {effort && !searching && !ordering ? (
                    <>
                        <DropdownMenuSeparator />
                        <EffortSubmenu effort={effort} />
                    </>
                ) : null}
                {more && !ordering ? (
                    <MoreModels
                        onMore={() => setLimit((current) => current + MODELS_PAGE)}
                        label={t("picker.more")}
                    />
                ) : null}
                {choice && !searching && !ordering ? (
                    <>
                        {automatic ? null : (
                            <>
                                <DropdownMenuSeparator />
                                <DropdownMenuLabel>{t("picker.payer")}</DropdownMenuLabel>
                            </>
                        )}
                        {(provider?.provider === ZEN_FREE_SLUG ? [] : (provider?.payers ?? [])).map(
                            (payer) => (
                                <DropdownMenuItem
                                    key={payer}
                                    onSelect={() => onChoice({ ...withoutKeyOwner(choice), payer })}
                                >
                                    {t(`picker.${payer}`)}
                                    <Mark on={(choice.payer ?? provider?.payers[0]) === payer} />
                                </DropdownMenuItem>
                            )
                        )}
                        {automatic ? null : (
                            <DropdownMenuItem disabled title={t("picker.signinReason")}>
                                <span className="text-foreground-subtle">{t("picker.signin")}</span>
                            </DropdownMenuItem>
                        )}
                    </>
                ) : null}
                {searching || ordering ? null : (
                    <>
                        <DropdownMenuSeparator />
                        {providers.length > 1 ? (
                            <DropdownMenuItem
                                onSelect={(event) => {
                                    event.preventDefault();
                                    setOrdering(true);
                                }}
                            >
                                <ArrowDownUp className="size-3.5 shrink-0" aria-hidden />
                                {t("picker.order")}
                            </DropdownMenuItem>
                        ) : null}
                        <DropdownMenuItem asChild>
                            <Link href={MARKETPLACE_PATH}>{t("picker.browse")}</Link>
                        </DropdownMenuItem>
                        <DropdownMenuItem asChild>
                            <Link href="/polar/settings/providers">{t("picker.manage")}</Link>
                        </DropdownMenuItem>
                    </>
                )}
            </DropdownMenuContent>
        </DropdownMenu>
    );
}
