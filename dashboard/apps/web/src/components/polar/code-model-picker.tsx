"use client";

/**
 * Code's one picker: a model, from one of the person's sources. It opens the
 * same menu as the chat's (`model-picker-menu.tsx`), with each source - a subscription, an API key, the
 * deployment's keys, a machine's own sign-in - as a group, "Recent" on top and
 * the groups in the person's own order. A search instead ranks the maker's
 * own group first (`isFirstParty`), and each model row draws its maker's own
 * logo (`modelMaker`) beside it. Which tool runs the pick is
 * `resolveCodeEngine`'s business; no tool is named here.
 */

import { LimitsLeft } from "@/components/polar/access/limits-left";
import Fuse from "fuse.js";
import { cn } from "@polaris/ui";
import * as core from "@polaris/core";
import { KeyRound, Shuffle } from "lucide-react";
import { repoSlugKey } from "@/lib/agents/repo-model";
import type { NamespaceTranslator } from "@/lib/i18n/types";
import { AgentLogo, IntegrationLogo } from "@/components/logos";
import { cleanModelId, isModelId } from "@/lib/polar/model-id";
import { useCallback, useMemo, type ReactNode } from "react";
import type { SourceProblem } from "@/lib/polar/source-problems";
import { applyOrder, favoriteKey } from "@/lib/polar/picker-order";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { usePickerPrefs } from "@/components/polar/elements/use-picker-prefs";
import { claudeProviderOf, planProviderOf } from "@/lib/polar/chatgpt-plan/accounts";
import { SheetMenuItem, SheetMenuLabel } from "@/components/polar/elements/sheet-menu";
import {
    ModelPickerMenu,
    type PickerGroup,
    type PickerRow
} from "@/components/polar/elements/model-picker-menu";
import {
    effortPanel,
    speedPanel,
    type ModelSpeed,
    makerLogo,
    MODEL_TRIGGER,
    type ModelEffort
} from "@/components/polar/elements/model-selector";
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

interface Row extends PickerRow {
    readonly title: string;
    readonly entry: CodeSourceModel;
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

/** A source as the picker's menu lists it. */
function codeGroup(
    source: CodeSource,
    models: readonly Row[],
    blocked: string | undefined,
    t: Words
): PickerGroup<Row> {
    return {
        key: source.key,
        title: sourceTitle(source, t),
        detail: sourceDetail(source, t),
        mark: (className) => <SourceMark source={source} className={className} />,
        notes: source.readiness === "missing" ? [t("code.notSignedIn")] : [],
        blocked,
        // A plan, or a tool signed in with one: there is no bill per token.
        included: source.kind === "subscription" || source.kind === "machine",
        models
    };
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
    speed = null,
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
    /** Set where the session's model has a faster tier. */
    speed?: ModelSpeed | null;
}) {
    const t = useTranslations("polar");
    const { prefs } = usePickerPrefs();
    const ordered = useMemo(
        () => applyOrder(sources ?? [], (source) => source.key, prefs.order),
        [sources, prefs.order]
    );
    const rowName = (model: CodeSourceModel) =>
        model.model ? model.name : t("code.sources.default");
    const rows = useMemo<Row[]>(
        () =>
            ordered.flatMap((source) =>
                source.models.map((entry) => ({
                    source: source.key,
                    title: `${sourceTitle(source, t)} ${sourceDetail(source, t) ?? ""}`,
                    entry,
                    model: entry.model,
                    name: rowName(entry),
                    facts: entry.facts,
                    mark: entry.model
                        ? () => (
                              <IntegrationLogo
                                  slug={makerLogo(entry.model!) ?? modelMaker(entry)}
                                  name={modelMaker(entry)}
                                  className="size-3.5 shrink-0"
                              />
                          )
                        : undefined
                }))
            ),
        // eslint-disable-next-line react-hooks/exhaustive-deps
        [ordered]
    );
    const index = useMemo(
        () =>
            new Fuse(rows, {
                keys: ["name", "model", "title"],
                threshold: 0.35,
                ignoreLocation: true
            }),
        [rows]
    );
    const grouped = useCallback(
        (found: readonly Row[]) =>
            ordered
                .map((entry) =>
                    codeGroup(
                        entry,
                        found.filter((row) => row.source === entry.key),
                        unavailable?.[entry.key],
                        t
                    )
                )
                .filter((group) => group.models.length > 0),
        [ordered, unavailable, t]
    );
    const groups = useMemo(() => grouped(rows), [grouped, rows]);
    /** The models a pasted id names, ones this caller can pick first. */
    const exactRows = useCallback(
        (query: string) => {
            const usable = (row: Row) => Number(!unavailable?.[row.source]);
            return rows
                .filter((row) => {
                    const owner = ordered.find((entry) => entry.key === row.source);
                    return owner ? isRowId(query, owner, row.entry, modelIds) : false;
                })
                .sort((left, right) => usable(right) - usable(left));
        },
        [rows, ordered, unavailable, modelIds]
    );
    const find = useCallback(
        (query: string) => {
            const exact = exactRows(query);
            const fuzzy = index.search(query.trim()).map((result) => result.item);
            // A model's maker answers first (Anthropic for "claude"), then the
            // resellers; the person's own order holds within each (a stable sort).
            const firstParty = (group: PickerGroup<Row>) => {
                const owner = ordered.find((entry) => entry.key === group.key);
                return Number(
                    owner ? group.models.some((row) => isFirstParty(owner, row.entry)) : false
                );
            };
            const place = (group: PickerGroup<Row>) => {
                const at = exact.findIndex((row) => row.source === group.key);
                return at < 0 ? exact.length : at;
            };
            return grouped([...exact, ...fuzzy.filter((row) => !exact.includes(row))]).sort(
                (left, right) => place(left) - place(right) || firstParty(right) - firstParty(left)
            );
        },
        [exactRows, index, ordered, grouped]
    );
    /** Any model id can be typed: a tool's list, however it was read, is never
     *  the whole of what it accepts. */
    const typedRows = (query: string): ReactNode => {
        const typed = cleanModelId(query);
        const exact = exactRows(query);
        // A listed model's full id is that model, never a new name to send elsewhere.
        if (exact.length > 0 && exact.every((row) => row.model !== typed)) return null;
        if (!core.SAFE_MODEL_ID.test(typed)) return null;
        const targets = typedTargets(
            ordered.filter((entry) => !unavailable?.[entry.key]),
            typed,
            t
        );
        if (targets.length === 0) return null;
        return (
            <div data-typed-model>
                <SheetMenuLabel>{t("picker.typed")}</SheetMenuLabel>
                {targets.map(({ source: entry, title, detail }) => {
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
                            <SourceMark source={entry} className="size-3.5 shrink-0" />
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
        );
    };

    const source = ordered.find((entry) => entry.key === value?.source) ?? null;
    const model = source?.models.find((entry) => entry.model === (value?.model ?? null)) ?? null;
    const auto = isAutomaticPick(value);
    const label = auto
        ? t("picker.automatic")
        : source
          ? `${model ? rowName(model) : (value?.model ?? t("code.sources.default"))} - ${sourceTitle(source, t)}`
          : (unknownLabel ?? t("picker.none"));

    return (
        <ModelPickerMenu
            note={<LimitsLeft />}
            title={t("code.model")}
            disabled={disabled || sources === null}
            open={open}
            onOpenChange={onOpenChange}
            groups={groups}
            find={find}
            picked={value && !auto ? favoriteKey(value.source, value.model) : null}
            onPick={(row) =>
                onChange({ source: row.source, provider: row.entry.provider, model: row.model })
            }
            extra={typedRows}
            problems={problems}
            panels={[...effortPanel(effort, t), ...speedPanel(speed, t)]}
            automatic={
                automatic
                    ? {
                          picked: auto,
                          hint: automaticHint ?? t("picker.automaticHint"),
                          onPick: () => onChange(AUTOMATIC_PICK)
                      }
                    : null
            }
            trigger={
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
            }
        />
    );
}
