"use client";

/**
 * Code's one picker: a model, from one of the person's sources. Drawn as the
 * chat's model selector (provider marks, a fuzzy search, rows added as the
 * list scrolls), with each source - a subscription, an API key, the
 * deployment's keys, a machine's own sign-in - as a group, "Recent" on top and
 * the groups in the person's own order. A search instead ranks the maker's
 * own group first (`isFirstParty`), and each model row draws its maker's own
 * logo (`modelMaker`) beside it. Which tool runs the pick is
 * `resolveCodeEngine`'s business; no tool is named here.
 */

import Fuse from "fuse.js";
import * as core from "@polaris/core";
import Link from "next/link";
import { MARKETPLACE_PATH } from "@/lib/marketplace/address";
import { useEffect, useMemo, useState } from "react";
import {
    ArrowDownUp,
    Check,
    ChevronLeft,
    ChevronRight,
    History,
    KeyRound,
    Shuffle
} from "lucide-react";
import { cn, MenuSearch } from "@polaris/ui";
import {
    SheetMenu,
    SheetMenuContent,
    SheetMenuItem,
    SheetMenuLabel,
    SheetMenuSeparator,
    SheetMenuTrigger
} from "@/components/polar/elements/sheet-menu";
import { applyOrder } from "@/lib/polar/picker-order";
import { SourceProblemNotes } from "@/components/polar/elements/source-problem-notes";
import type { SourceProblem } from "@/lib/polar/source-problems";
import type { NamespaceTranslator } from "@/lib/i18n/types";
import { AgentLogo, IntegrationLogo } from "@/components/logos";
import { useTranslations } from "@/components/i18n/i18n-provider";
import {
    AUTOMATIC_PICK,
    isAutomaticPick,
    isFirstParty,
    isPolarSource,
    modelMaker,
    type CodePick,
    type CodeSource,
    type CodeSourceModel
} from "@/lib/polar/agents/code-sources";
import { repoSlugKey } from "@/lib/agents/repo-model";
import { cleanModelId, isModelId } from "@/lib/polar/model-id";
import { claudeProviderOf, planProviderOf } from "@/lib/polar/chatgpt-plan/accounts";
import {
    firstModels,
    MODEL_TRIGGER,
    MODELS_PAGE,
    MoreModels,
    type ModelEffort
} from "@/components/polar/elements/model-selector";
import { SourceOrderList } from "@/components/polar/elements/source-order";
import { usePickerPrefs } from "@/components/polar/elements/use-picker-prefs";

type Words = NamespaceTranslator<"polar">;

/** What a source is called: its kind ("Claude subscription", "OpenRouter"). */
export function sourceTitle(source: CodeSource, t: Words): string {
    if (source.kind === "polar") return source.label;
    return t(`code.sources.${source.label}` as Parameters<Words>[0]);
}

/** Whose it is: the account, the machine, or the deployment. */
export function sourceDetail(source: CodeSource, t: Words): string | null {
    if (source.kind === "machine") return t("code.sources.machine");
    if (source.kind === "server") return t("code.sources.provided");
    if (source.mine === false) {
        return source.account
            ? t("code.sources.sharedAccount", { account: source.account })
            : t("code.sources.provided");
    }
    return source.account;
}

export function SourceMark({ source, className }: { source: CodeSource; className: string }) {
    if (source.logo)
        return (
            <IntegrationLogo
                slug={source.logo}
                name={source.vendor || undefined}
                className={className}
            />
        );
    const engine = source.engines[0];
    return engine ? (
        <AgentLogo id={engine} label={source.vendor} className={className} />
    ) : (
        <KeyRound className={className} aria-hidden />
    );
}

function Mark({ on }: { on: boolean }) {
    return <Check className={cn("ms-auto size-3.5 shrink-0 text-primary", !on && "opacity-0")} />;
}

interface Row {
    readonly source: string;
    readonly title: string;
    readonly model: CodeSourceModel;
    readonly name: string;
}

/** The most sources a typed model id is offered with, so a long list of keys
 *  does not bury the search. */
const TYPED_SOURCES = 5;

/** Whether a model id typed by hand can go to this source: a tool Polaris can
 *  hand a model to, or one of Polar's providers that is sent the id as is (an
 *  API key's own endpoint). The rest keep to their listed models. */
const takesTyped = (source: CodeSource) =>
    isPolarSource(source.key)
        ? source.typedModels === true
        : Boolean(source.engines[0] && core.agentTakesModel(source.engines[0]));

/** The sources a typed id is offered with: each connection once, under the
 *  same name and owner its group shows, so two sign-ins to one vendor (an
 *  account and this machine's) read as the two they are, and two that would
 *  read the same are one row. */
function typedTargets(
    sources: readonly CodeSource[],
    typed: string,
    t: Words
): { source: CodeSource; title: string; detail: string | null }[] {
    const seen = new Set<string>();
    const targets: { source: CodeSource; title: string; detail: string | null }[] = [];
    for (const source of sources) {
        if (!takesTyped(source) || source.models.some((row) => row.model === typed)) continue;
        const title = sourceTitle(source, t);
        const detail = sourceDetail(source, t);
        const label = JSON.stringify([title, detail]);
        if (seen.has(label)) continue;
        seen.add(label);
        targets.push({ source, title, detail });
        if (targets.length === TYPED_SOURCES) break;
    }
    return targets;
}

/** Whether what was typed is an id of this source's model: as listed, as a plan
 *  account's own provider names it, or as `modelIds` says it is stored. */
function isRowId(
    typed: string,
    source: CodeSource,
    model: CodeSourceModel,
    modelIds: Readonly<Record<string, string>> | null
): boolean {
    if (!model.model) return false;
    const stored = modelIds?.[repoSlugKey(source.key, model.model)];
    const known = stored ? [stored] : [];
    if (source.key.startsWith("account:")) {
        const account = source.key.slice("account:".length);
        if (source.logo === "openai") known.push(`${planProviderOf(account)}/${model.model}`);
        if (source.logo === "anthropic") known.push(`${claudeProviderOf(account)}/${model.model}`);
    }
    return isModelId(typed, model.provider, model.model, known);
}

const same = (pick: CodePick | null, source: string, model: string | null) =>
    pick?.source === source && pick.model === model;

/** The effort steps, drawn inside the model menu with a way back to the list. */
function EffortSteps({ effort, onBack }: { effort: ModelEffort; onBack: () => void }) {
    const t = useTranslations("polar");
    const top = effort.levels.length > 2 ? effort.levels.at(-1) : undefined;
    return (
        <>
            <SheetMenuItem
                onSelect={(event) => {
                    event.preventDefault();
                    onBack();
                }}
            >
                <ChevronLeft className="size-3.5 shrink-0" aria-hidden />
                <span className="min-w-0 truncate">{t("effort.title")}</span>
            </SheetMenuItem>
            <p className="px-2 pt-1 pb-2 text-xs text-muted-foreground">{t("effort.intro")}</p>
            {effort.levels.map((level) => (
                <SheetMenuItem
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
                    <Check
                        aria-hidden
                        className={
                            level === effort.value
                                ? "ms-auto size-3.5 shrink-0 text-primary"
                                : "ms-auto size-3.5 shrink-0 opacity-0"
                        }
                    />
                </SheetMenuItem>
            ))}
        </>
    );
}

export function CodeModelPicker({
    sources,
    value,
    onChange,
    automatic,
    disabled,
    open,
    onOpenChange,
    effort = null,
    problems = null,
    unavailable = null,
    triggerClassName,
    automaticHint,
    unknownLabel,
    modelIds = null
}: {
    /** `repoSlugKey(source, model)` -> the id the caller stores for it, so that
     *  id pasted into the search finds the model. */
    modelIds?: Readonly<Record<string, string>> | null;
    /** Source keys the caller cannot use, with the reason in the reader's
     *  words: listed grayed and unpickable, so the person sees why a source
     *  they connected is not on offer here instead of not finding it. */
    unavailable?: Readonly<Record<string, string>> | null;
    /** Replaces the composer chip look, for a picker that is a form field. */
    triggerClassName?: string;
    /** Replaces the line under Automatic, when Automatic means something else here. */
    automaticHint?: string;
    /** What the button says for a value no listed source holds (a stored model). */
    unknownLabel?: string;
    /** Sources that are connected but listed nothing, with why. */
    problems?: readonly SourceProblem[] | null;
    /** Null while they are on their way. */
    sources: readonly CodeSource[] | null;
    value: CodePick | null;
    onChange: (pick: CodePick) => void;
    /** Whether Polar's Automatic is offered. */
    automatic: boolean;
    disabled: boolean;
    /** Held by the caller when given, so a "/model" can open it. */
    open?: boolean;
    onOpenChange?: (open: boolean) => void;
    /** The picked tool's effort steps, chosen inside this menu; none when it
     *  takes no effort level. */
    effort?: ModelEffort | null;
}) {
    const t = useTranslations("polar");
    const { prefs, setOrder, failed } = usePickerPrefs();
    // The effort steps drawn in place of the list, the way a submenu opens,
    // which works the same in a dropdown and in a phone sheet.
    const [choosingEffort, setChoosingEffort] = useState(false);
    const [query, setQuery] = useState("");
    const [ordering, setOrdering] = useState(false);
    const [limit, setLimit] = useState(MODELS_PAGE);
    useEffect(() => setLimit(MODELS_PAGE), [query]);

    const ordered = useMemo(
        () => applyOrder(sources ?? [], (source) => source.key, prefs.order),
        [sources, prefs.order]
    );
    const rowName = (model: CodeSourceModel) =>
        model.model ? model.name : t("code.sources.default");
    const rows = useMemo<Row[]>(
        () =>
            ordered.flatMap((source) =>
                source.models.map((model) => ({
                    source: source.key,
                    title: `${sourceTitle(source, t)} ${sourceDetail(source, t) ?? ""}`,
                    model,
                    name: model.model ? model.name : t("code.sources.default")
                }))
            ),
        // eslint-disable-next-line react-hooks/exhaustive-deps
        [ordered]
    );
    const index = useMemo(
        () =>
            new Fuse(rows, {
                keys: ["name", "model.model", "title"],
                threshold: 0.35,
                ignoreLocation: true
            }),
        [rows]
    );
    const searching = query.trim().length > 0;
    // The models a pasted id names, ones this caller can pick first.
    const exact = useMemo(() => {
        if (!searching) return [];
        const usable = (row: Row) => Number(!unavailable?.[row.source]);
        return rows
            .filter((row) => {
                const owner = ordered.find((entry) => entry.key === row.source);
                return owner ? isRowId(query, owner, row.model, modelIds) : false;
            })
            .sort((left, right) => usable(right) - usable(left));
    }, [ordered, rows, query, searching, modelIds, unavailable]);
    const groups = useMemo(() => {
        const fuzzy = searching ? index.search(query.trim()).map((result) => result.item) : rows;
        const found = [...exact, ...fuzzy.filter((row) => !exact.includes(row))];
        const grouped = ordered
            .map((source) => ({ source, models: found.filter((row) => row.source === source.key) }))
            .filter((group) => group.models.length > 0);
        if (!searching) return grouped;
        // A model's maker answers first (Anthropic for "claude"), then the
        // resellers; the person's own order holds within each (a stable sort).
        const firstParty = (group: (typeof grouped)[number]) =>
            group.models.some((row) => isFirstParty(group.source, row.model));
        const place = (group: (typeof grouped)[number]) => {
            const at = exact.findIndex((row) => row.source === group.source.key);
            return at < 0 ? exact.length : at;
        };
        return [...grouped].sort(
            (left, right) =>
                place(left) - place(right) || Number(firstParty(right)) - Number(firstParty(left))
        );
    }, [ordered, rows, index, query, searching, exact]);
    const { shown, more } = useMemo(() => firstModels(groups, limit), [groups, limit]);
    // Any model id can be typed: a tool's list, however it was read, is never
    // the whole of what it accepts.
    const typed = cleanModelId(query);
    // A listed model's full id is that model, never a new name to send elsewhere.
    const qualified = exact.length > 0 && exact.every((row) => row.model.model !== typed);
    const typedSources = useMemo(
        () => (searching && !qualified && core.SAFE_MODEL_ID.test(typed) ? typedTargets(ordered.filter((entry) => !unavailable?.[entry.key]), typed, t) : []),
        // eslint-disable-next-line react-hooks/exhaustive-deps
        [ordered, searching, typed, qualified]
    );
    const recent = useMemo(
        () =>
            prefs.recent.flatMap((pick) => {
                const source = ordered.find((entry) => entry.key === pick.source);
                if (source && unavailable?.[source.key]) return [];
                const model = source?.models.find((entry) => entry.model === pick.model);
                return source && model ? [{ source, model }] : [];
            }),
        // eslint-disable-next-line react-hooks/exhaustive-deps
        [prefs.recent, ordered]
    );

    const source = ordered.find((entry) => entry.key === value?.source) ?? null;
    const model = source?.models.find((entry) => entry.model === (value?.model ?? null)) ?? null;
    const auto = isAutomaticPick(value);
    const label = auto
        ? t("picker.automatic")
        : source
          ? `${model ? rowName(model) : (value?.model ?? t("code.sources.default"))} - ${sourceTitle(source, t)}`
          : (unknownLabel ?? t("picker.none"));
    const pick = (entry: CodeSource, row: CodeSourceModel) =>
        onChange({ source: entry.key, provider: row.provider, model: row.model });

    return (
        <SheetMenu
            open={open}
            onOpenChange={(next) => {
                onOpenChange?.(next);
                if (next) return;
                setQuery("");
                setOrdering(false);
                setChoosingEffort(false);
                setLimit(MODELS_PAGE);
            }}
        >
            <SheetMenuTrigger disabled={disabled || sources === null}>
                <button
                    type="button"
                    title={label}
                    aria-label={`${t("code.model")}: ${label}`}
                    className={cn(triggerClassName ?? MODEL_TRIGGER, "disabled:opacity-60")}
                >
                    {auto ? (
                        <Shuffle className="size-3.5 shrink-0" aria-hidden />
                    ) : source ? (
                        <SourceMark source={source} className="size-3.5 shrink-0" />
                    ) : (
                        <KeyRound className="size-3.5 shrink-0" aria-hidden />
                    )}
                    <span className="min-w-0 truncate text-foreground" title={label}>
                        {label}
                    </span>
                </button>
            </SheetMenuTrigger>
            <SheetMenuContent
                title={t("code.model")}
                align="start"
                className="max-h-[min(24rem,var(--radix-dropdown-menu-content-available-height))] w-80 max-w-[calc(100vw-2rem)] overflow-y-auto overscroll-contain pt-2"
                onEscapeKeyDown={(event) => {
                    if (!query) return;
                    event.preventDefault();
                    setQuery("");
                }}
            >
                {effort && choosingEffort ? (
                    <EffortSteps effort={effort} onBack={() => setChoosingEffort(false)} />
                ) : ordering ? (
                    <>
                        <SheetMenuLabel>{t("picker.order")}</SheetMenuLabel>
                        <SourceOrderList
                            entries={ordered.map((entry) => ({
                                key: entry.key,
                                name: [sourceTitle(entry, t), sourceDetail(entry, t)]
                                    .filter(Boolean)
                                    .join(" - "),
                                icon: <SourceMark source={entry} className="size-3.5 shrink-0" />
                            }))}
                            order={prefs.order}
                            onOrder={setOrder}
                        />
                        {failed ? (
                            <p role="alert" className="px-2 pb-1 text-xs text-danger-ink">
                                {t("picker.orderFailed")}
                            </p>
                        ) : null}
                        <SheetMenuSeparator />
                        <SheetMenuItem
                            onSelect={(event) => {
                                event.preventDefault();
                                setOrdering(false);
                            }}
                        >
                            {t("picker.orderDone")}
                        </SheetMenuItem>
                    </>
                ) : (
                    <>
                        {!searching ? <SourceProblemNotes problems={problems} /> : null}
                        {rows.length > 0 ? (
                            <MenuSearch
                                value={query}
                                onChange={setQuery}
                                placeholder={t("picker.search")}
                            />
                        ) : null}
                        {searching && groups.length === 0 && typedSources.length === 0 ? (
                            <p className="px-2 py-3 text-center text-xs text-muted-foreground">
                                {t("picker.noMatch")}
                            </p>
                        ) : null}
                        {!searching && automatic ? (
                            <>
                                <SheetMenuItem
                                    onSelect={() => onChange(AUTOMATIC_PICK)}
                                    className="items-start"
                                >
                                    <Shuffle
                                        className="mt-0.5 size-3.5 shrink-0 text-primary"
                                        aria-hidden
                                    />
                                    <span className="flex min-w-0 flex-col">
                                        <span className="truncate">{t("picker.automatic")}</span>
                                        <span className="text-xs text-muted-foreground">
                                            {automaticHint ?? t("picker.automaticHint")}
                                        </span>
                                    </span>
                                    <Mark on={auto} />
                                </SheetMenuItem>
                                <SheetMenuSeparator />
                            </>
                        ) : null}
                        {!searching && recent.length > 0 ? (
                            <>
                                <SheetMenuLabel className="flex items-center gap-1.5">
                                    <History className="size-3.5 shrink-0" aria-hidden />
                                    {t("picker.recent")}
                                </SheetMenuLabel>
                                {recent.map((entry) => (
                                    <SheetMenuItem
                                        key={`recent-${entry.source.key}-${entry.model.model ?? ""}`}
                                        onSelect={() => pick(entry.source, entry.model)}
                                    >
                                        <SourceMark
                                            source={entry.source}
                                            className="size-3.5 shrink-0"
                                        />
                                        <span
                                            className="min-w-0 truncate"
                                            title={rowName(entry.model)}
                                        >
                                            {rowName(entry.model)}
                                        </span>
                                        <span className="min-w-0 shrink truncate text-xs text-muted-foreground">
                                            {sourceTitle(entry.source, t)}
                                        </span>
                                    </SheetMenuItem>
                                ))}
                                <SheetMenuSeparator />
                            </>
                        ) : null}
                        {shown.map((group) => {
                            const detail = sourceDetail(group.source, t);
                            return (
                                <div key={group.source.key} data-source={group.source.key}>
                                    <SheetMenuLabel className="flex min-w-0 items-center gap-1.5">
                                        <SourceMark
                                            source={group.source}
                                            className="size-3.5 shrink-0"
                                        />
                                        <span
                                            className="min-w-0 truncate"
                                            title={sourceTitle(group.source, t)}
                                        >
                                            {sourceTitle(group.source, t)}
                                        </span>
                                        {detail ? (
                                            <span
                                                className="min-w-0 truncate text-xs font-normal text-muted-foreground"
                                                title={detail}
                                            >
                                                {detail}
                                            </span>
                                        ) : null}
                                    </SheetMenuLabel>
                                    {group.source.readiness === "missing" ? (
                                        <p className="px-2 pb-1 text-xs text-muted-foreground">
                                            {t("code.notSignedIn")}
                                        </p>
                                    ) : null}
                                    {unavailable?.[group.source.key] ? (
                                        <p
                                            data-unavailable
                                            className="px-2 pb-1 text-xs text-muted-foreground"
                                        >
                                            {unavailable[group.source.key]}
                                        </p>
                                    ) : null}
                                    {group.models.map((row) => (
                                        <SheetMenuItem
                                            key={row.model.model ?? "default"}
                                            disabled={Boolean(unavailable?.[group.source.key])}
                                            onSelect={() => pick(group.source, row.model)}
                                        >
                                            {row.model.model ? (
                                                <IntegrationLogo
                                                    slug={modelMaker(row.model)}
                                                    name={modelMaker(row.model)}
                                                    className="size-3.5 shrink-0"
                                                />
                                            ) : null}
                                            <span className="min-w-0 truncate" title={row.name}>
                                                {row.name}
                                            </span>
                                            <Mark
                                                on={same(value, group.source.key, row.model.model)}
                                            />
                                        </SheetMenuItem>
                                    ))}
                                </div>
                            );
                        })}
                        {typedSources.length > 0 ? (
                            <div data-typed-model>
                                <SheetMenuLabel>{t("picker.typed")}</SheetMenuLabel>
                                {typedSources.map(({ source: entry, title, detail }) => {
                                    const owner = detail ? `${title} - ${detail}` : title;
                                    return (
                                        <SheetMenuItem
                                            key={`typed-${entry.key}`}
                                            onSelect={() =>
                                                onChange({
                                                    source: entry.key,
                                                    provider: entry.models[0]?.provider ?? "",
                                                    model: typed
                                                })
                                            }
                                        >
                                            <SourceMark
                                                source={entry}
                                                className="size-3.5 shrink-0"
                                            />
                                            <span className="min-w-0 truncate" title={typed}>
                                                {t("picker.useTyped", { model: typed })}
                                            </span>
                                            <span
                                                className="min-w-0 shrink truncate text-xs text-muted-foreground"
                                                title={owner}
                                            >
                                                {owner}
                                            </span>
                                        </SheetMenuItem>
                                    );
                                })}
                            </div>
                        ) : null}
                        {more ? (
                            <MoreModels
                                onMore={() => setLimit((current) => current + MODELS_PAGE)}
                                label={t("picker.more")}
                            />
                        ) : null}
                        {searching ? null : (
                            <>
                                <SheetMenuSeparator />
                                {effort ? (
                                    <SheetMenuItem
                                        onSelect={(event) => {
                                            event.preventDefault();
                                            setChoosingEffort(true);
                                        }}
                                    >
                                        <span className="min-w-0 flex-1 truncate">
                                            {t("effort.title")}
                                        </span>
                                        <span className="min-w-0 truncate text-xs text-muted-foreground">
                                            {effort.value === null
                                                ? t("effort.default")
                                                : effort.labelOf(effort.value)}
                                        </span>
                                        <ChevronRight
                                            className="size-3.5 shrink-0 text-muted-foreground"
                                            aria-hidden
                                        />
                                    </SheetMenuItem>
                                ) : null}
                                {ordered.length > 1 ? (
                                    <SheetMenuItem
                                        onSelect={(event) => {
                                            event.preventDefault();
                                            setOrdering(true);
                                        }}
                                    >
                                        <ArrowDownUp className="size-3.5 shrink-0" aria-hidden />
                                        {t("picker.order")}
                                    </SheetMenuItem>
                                ) : null}
                                <SheetMenuItem asChild>
                                    <Link href={MARKETPLACE_PATH}>{t("picker.browse")}</Link>
                                </SheetMenuItem>
                                <SheetMenuItem asChild>
                                    <Link href="/polar/settings/providers">
                                        {t("picker.manage")}
                                    </Link>
                                </SheetMenuItem>
                            </>
                        )}
                    </>
                )}
            </SheetMenuContent>
        </SheetMenu>
    );
}
