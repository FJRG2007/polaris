"use client";

/**
 * Choosing what a credential may do, at a size that keeps growing: the
 * permissions section of an API key's page and of a connected assistant's.
 *
 * There are dozens of permissions and there will be a hundred: every app
 * Polaris grows adds two or three, and a flat checklist of a hundred boxes is a
 * form nobody reads - people tick the broadest thing they recognize and move on,
 * which is exactly how credentials end up carrying half an account.
 *
 * So the list behaves like a list rather than like a form. It opens closed, one
 * row per area with a count beside it, and only what somebody actually opens is
 * on screen. A search box narrows to matching permissions across every area at
 * once and opens the areas that matched. What has been chosen is drawn as chips
 * at the top, so the answer to "what does this carry" is one line and never a
 * scroll back through the sections. An area whose scopes are a plain none /
 * read / read and write choice gets that choice beside its name.
 *
 * Every other area with more than one scope gets a quick choice - Full, Read
 * only, None - and, once opened, is split by the part of the app each scope
 * reaches (the menu, the orders), each part with its own None / View / Edit.
 * Those are names for sets of scopes (`lib/permission-groups.ts`): nothing new
 * is stored, and a set no choice describes reads as custom. A dangerous scope -
 * one that moves money, deletes records or changes how the app runs - is marked
 * with the reason and is never ticked by Full or by the area's box: only its
 * own box gives it. A scope the requester asked for is marked as requested.
 *
 * Picking a broad permission ticks the narrower ones it cannot work without,
 * and those stay ticked and locked while the broader one is held, so the list
 * always shows what will actually be carried rather than what was clicked.
 *
 * The vocabulary is the caller's: what a scope is called, what it implies, and
 * what counts as a change or as dangerous. A key's permissions and an
 * assistant's MCP scopes are different sets with the same shape, and this is
 * the one screen for both.
 */

import type { NamespaceKey } from "@/lib/i18n/types";
import { scopeGroupKey } from "@/lib/api-key-scopes";
import { useMemo, useState, type ReactNode } from "react";
import { ChevronRight, Info, Search, X } from "lucide-react";
import { useTranslations } from "@/components/i18n/i18n-provider";
import {
    levelOf,
    withLevel,
    type ScopeExpander,
    type ScopeLevel,
    type ScopeLevels
} from "@/lib/scope-levels";
import {
    appChoice,
    choicesFor,
    domainGroups,
    readsByName,
    withAppChoice,
    type AppChoice,
    type ScopeTraits
} from "@/lib/permission-groups";
import {
    AppLogo,
    Badge,
    Button,
    Checkbox,
    Input,
    SegmentedControl,
    cn,
    hasAppLogo,
    settingType
} from "@polaris/ui";

/** How many chips are drawn before the rest fold behind "+N more". */
const CHIP_LIMIT = 24;

/** One area of the list: its name (already in the reader's words), its scopes
 *  in the order drawn, the app whose logo is beside it, and its levels. */
export interface PermissionArea<S extends string> {
    readonly title: string;
    readonly scopes: readonly S[];
    readonly app?: string;
    readonly levels?: ScopeLevels<S>;
}

export interface PermissionPickerProps<S extends string> {
    areas: readonly PermissionArea<S>[];
    /** Scopes ticked by hand. What is carried is this, expanded. */
    selected: readonly S[];
    onChange: (scopes: S[]) => void;
    /** Completes a set with what its members imply. */
    expand: ScopeExpander<S>;
    /** What a scope carries with it, itself excluded. */
    implies: (scope: S) => readonly S[];
    label: (scope: S) => string;
    /** The sentence under a scope, when it has one. */
    hint?: (scope: S) => string;
    /** Whether a scope changes something; by default, whatever is not named
     *  `.read` or `.view`. */
    isWrite?: (scope: S) => boolean;
    /** Scopes kept out of Full and the area's box, marked with a reason. */
    dangerous?: (scope: S) => boolean;
    /** The mark on a dangerous scope, when the caller has its own word. */
    dangerousLabel?: string;
    /** Why a dangerous scope is marked, when the caller has its own reason. */
    dangerousHint?: string;
    /** Scopes the requester asked for, marked as requested. */
    requested?: (scope: S) => boolean;
    /** What a scope lets the holder do, behind an info button on its row. */
    explain?: { label: (scope: S) => string; render: (scope: S) => ReactNode };
    /** Said when nothing can be offered at all. */
    emptyText: string;
}

type Choice = Exclude<AppChoice, "custom">;

/** An area's name in the reader's words, falling back to its English. */
export function areaTitle(t: ReturnType<typeof useTranslations<"account">>, title: string): string {
    const key = scopeGroupKey(title);
    return t.has(key) ? t(key as NamespaceKey<"account">) : title;
}

export function PermissionPicker<S extends string>({
    areas,
    selected,
    onChange,
    expand,
    implies,
    label,
    hint,
    isWrite,
    dangerous,
    dangerousLabel,
    dangerousHint,
    requested,
    explain,
    emptyText
}: PermissionPickerProps<S>) {
    const t = useTranslations("account");
    const [search, setSearch] = useState("");
    /** Which areas the reader has opened. Closed is the default: the point of
     *  the sections is that a hundred permissions are not on screen at once. */
    const [open, setOpen] = useState<ReadonlySet<string>>(new Set());
    const [explained, setExplained] = useState<S | null>(null);
    const [allChips, setAllChips] = useState(false);

    const total = useMemo(() => areas.reduce((sum, area) => sum + area.scopes.length, 0), [areas]);
    const needle = search.trim().toLowerCase();
    const effective = useMemo(() => new Set(expand(selected)), [expand, selected]);
    const traits: ScopeTraits<S> = {
        isWrite: isWrite ?? ((scope: S) => !readsByName(scope)),
        isDangerous: dangerous ?? (() => false)
    };
    const dangerText = dangerousLabel ?? t("apiKeys.scopes.dangerous");
    const dangerReason = dangerousHint ?? t("apiKeys.scopes.dangerousHint");
    const chips = [...effective];
    const chipsShown = allChips ? chips : chips.slice(0, CHIP_LIMIT);

    /** Which held scope pulled an implied one in, for the "Included with" note. */
    function includedBy(scope: S): S | null {
        return selected.find((entry) => entry !== scope && implies(entry).includes(scope)) ?? null;
    }

    /** Whether a scope answers what was typed: its label, its hint, or the
     *  scope itself, which is what documentation and errors name. */
    function matches(scope: S): boolean {
        if (!needle) return true;
        return `${scope} ${label(scope)} ${hint?.(scope) ?? ""}`.toLowerCase().includes(needle);
    }

    function toggle(scope: S, checked: boolean) {
        onChange(checked ? [...selected, scope] : selected.filter((entry) => entry !== scope));
    }

    /** The Full / Read only / None control over a set of scopes. A set held
     *  in a shape no choice names leaves every option unpressed. */
    function choiceControl(scopes: readonly S[], aria: string, labels: Record<Choice, string>) {
        const current = appChoice(scopes, effective, traits);
        return (
            <SegmentedControl<Choice>
                size="sm"
                aria-label={aria}
                value={current === "custom" ? null : current}
                onValueChange={(next) => onChange(withAppChoice(selected, scopes, next, traits))}
                options={choicesFor(scopes, traits)
                    .filter((choice): choice is Choice => choice !== "custom")
                    .map((choice) => ({ value: choice, label: labels[choice] }))}
            />
        );
    }

    /** A part's heading: its translated name, or the id made readable. */
    function domainTitle(domain: string): string {
        if (domain === "") return t("apiKeys.scopes.general");
        const key = `apiKeys.scopes.domains.${domain}`;
        if (t.has(key)) return t(key as NamespaceKey<"account">);
        const words = domain.replace(/[._-]+/g, " ");
        return words.charAt(0).toUpperCase() + words.slice(1);
    }

    function scopeRow(scope: S) {
        const source = includedBy(scope);
        const sentence = hint?.(scope);
        const showing = explain !== undefined && explained === scope;
        const risky = traits.isDangerous(scope);
        return (
            <div key={scope} className="flex min-w-0 flex-col gap-1.5">
                <div className="flex min-w-0 items-start gap-2">
                    <label
                        className={cn(
                            settingType.body, "flex min-w-0 flex-1 items-start gap-2",
                            source ? "cursor-default" : "cursor-pointer"
                        )}
                    >
                        <Checkbox
                            className="mt-0.5"
                            checked={effective.has(scope)}
                            disabled={source !== null}
                            onChange={(event) => toggle(scope, event.target.checked)}
                        />
                        <span className="min-w-0 flex-1">
                            <span className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5">
                                <span className="min-w-0 break-words">{label(scope)}</span>
                                <code
                                    className="min-w-0 max-w-full truncate text-[0.6875rem] text-muted-foreground"
                                    title={scope}
                                >
                                    {scope}
                                </code>
                                {requested?.(scope) ? (
                                    <Badge variant="neutral">{t("apiKeys.scopes.requested")}</Badge>
                                ) : null}
                                {risky ? (
                                    <Badge variant="warning" title={dangerReason}>
                                        {dangerText}
                                    </Badge>
                                ) : null}
                                {source ? (
                                    <span className={settingType.hint}>
                                        {t("apiKeys.scopes.includedWith", { scope: label(source) })}
                                    </span>
                                ) : null}
                            </span>
                            {sentence ? (
                                <span className={cn(settingType.hint, "block break-words")}>{sentence}</span>
                            ) : null}
                            {risky ? (
                                <span className={cn(settingType.hint, "block break-words text-warning")}>
                                    {dangerReason}
                                </span>
                            ) : null}
                        </span>
                    </label>
                    {explain ? (
                        <button
                            type="button"
                            aria-expanded={showing}
                            aria-label={explain.label(scope)}
                            title={explain.label(scope)}
                            onClick={() => setExplained((current) => (current === scope ? null : scope))}
                            className={cn(
                                "shrink-0 rounded-sm p-0.5 text-muted-foreground hover:text-foreground",
                                showing && "text-primary"
                            )}
                        >
                            <Info aria-hidden className="size-4 shrink-0" />
                        </button>
                    ) : null}
                </div>
                {showing ? explain.render(scope) : null}
            </div>
        );
    }

    if (total === 0) {
        return <p className={cn(settingType.body, "text-muted-foreground")}>{emptyText}</p>;
    }

    return (
        <div className="flex flex-col gap-3">
            <div className="flex flex-wrap items-center gap-2">
                <span className="relative min-w-[12rem] flex-1">
                    <Search className="pointer-events-none absolute start-2 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
                    <Input
                        value={search}
                        onChange={(event) => setSearch(event.target.value)}
                        placeholder={t("apiKeys.scopes.filter")}
                        aria-label={t("apiKeys.scopes.filter")}
                        autoComplete="off"
                        className="ps-8"
                    />
                </span>
                <span className={settingType.hint}>
                    {t("apiKeys.scopes.selected", { count: effective.size, total })}
                </span>
            </div>

            {/* What will be carried, in one line. Each chip is the way to take
                a permission back off without finding its row again. Implied
                ones are shown but not removable: they go when the one that
                pulled them in goes. A long list folds behind "+N more". */}
            {effective.size > 0 && (
                <div className="flex flex-wrap gap-1.5">
                    {chipsShown.map((scope) => {
                        const source = includedBy(scope);
                        return source ? (
                            <Badge
                                key={scope}
                                variant="neutral"
                                title={t("apiKeys.scopes.includedWith", { scope: label(source) })}
                            >
                                {label(scope)}
                            </Badge>
                        ) : (
                            <button
                                key={scope}
                                type="button"
                                onClick={() => toggle(scope, false)}
                                aria-label={t("apiKeys.scopes.remove", { scope: label(scope) })}
                                title={t("apiKeys.scopes.remove", { scope: label(scope) })}
                                className={cn(settingType.small, "inline-flex max-w-full items-center gap-1 rounded border border-transparent bg-primary/15 px-1.5 py-px font-medium leading-[18px] text-primary transition-colors hover:bg-primary/25")}
                            >
                                <span className="min-w-0 truncate">{label(scope)}</span>
                                <X className="size-3 shrink-0" />
                            </button>
                        );
                    })}
                    {chips.length > CHIP_LIMIT ? (
                        <button
                            type="button"
                            onClick={() => setAllChips((current) => !current)}
                            className={cn(settingType.small, "rounded px-1.5 py-px font-medium text-muted-foreground hover:text-foreground")}
                        >
                            {allChips
                                ? t("apiKeys.scopes.fewer")
                                : t("apiKeys.scopes.more", { count: chips.length - CHIP_LIMIT })}
                        </button>
                    ) : null}
                </div>
            )}

            <div className="flex flex-col rounded-md border border-border">
                {areas.map((area) => {
                    const shown = area.scopes.filter(matches);
                    if (shown.length === 0) return null;
                    // A search opens what it found: hiding matches behind a
                    // closed row would be a search that answers nothing.
                    const expanded = needle.length > 0 || open.has(area.title);
                    const chosen = area.scopes.filter((scope) => effective.has(scope)).length;
                    // The area's box acts on what can be ticked by hand: a
                    // scope another one pulled in goes when that one goes, and
                    // a dangerous one is only ever given by its own box.
                    const bulk = area.scopes.filter(
                        (scope) => includedBy(scope) === null && !traits.isDangerous(scope)
                    );
                    const allHeld = bulk.length > 0 && bulk.every((scope) => effective.has(scope));
                    // Levels only where every scope they name is offered here.
                    const offered = new Set(area.scopes);
                    const levels =
                        area.levels && area.levels.write.every((scope) => offered.has(scope))
                            ? area.levels
                            : undefined;
                    const quick = !levels && area.scopes.length > 1;
                    const parts = expanded ? domainGroups(shown, traits.isWrite) : [];

                    return (
                        <div key={area.title} className="border-b border-border last:border-b-0">
                            <div className="flex min-w-0 flex-wrap items-center gap-x-2 ps-3">
                                <Checkbox
                                    checked={allHeld}
                                    indeterminate={!allHeld && chosen > 0}
                                    disabled={bulk.length === 0}
                                    aria-label={t("apiKeys.scopes.allInGroup", { group: area.title })}
                                    title={t("apiKeys.scopes.allInGroup", { group: area.title })}
                                    onChange={() =>
                                        onChange(
                                            allHeld
                                                ? selected.filter((entry) => !bulk.includes(entry))
                                                : [
                                                      ...selected,
                                                      ...bulk.filter(
                                                          (scope) => !selected.includes(scope)
                                                      )
                                                  ]
                                        )
                                    }
                                />
                                <button
                                    type="button"
                                    aria-expanded={expanded}
                                    onClick={() =>
                                        setOpen((current) => {
                                            const next = new Set(current);
                                            if (next.has(area.title)) next.delete(area.title);
                                            else next.add(area.title);
                                            return next;
                                        })
                                    }
                                    className={cn(settingType.body, "flex min-w-0 flex-1 basis-40 items-center gap-2 py-2 pe-3 text-start transition-colors hover:bg-muted/40")}
                                >
                                    <ChevronRight
                                        className={cn(
                                            "size-4 shrink-0 text-muted-foreground transition-transform duration-fast",
                                            expanded && "rotate-90"
                                        )}
                                    />
                                    {area.app && hasAppLogo(area.app) ? (
                                        <AppLogo appId={area.app} size={18} />
                                    ) : null}
                                    <span className="min-w-0 flex-1 truncate font-medium" title={area.title}>
                                        {area.title}
                                    </span>
                                    <span
                                        className={cn(
                                            settingType.small, "shrink-0",
                                            chosen > 0 ? "text-primary" : "text-muted-foreground"
                                        )}
                                    >
                                        {chosen > 0
                                            ? t("apiKeys.scopes.ofGroup", {
                                                  count: chosen,
                                                  total: area.scopes.length
                                              })
                                            : t("apiKeys.scopes.none")}
                                    </span>
                                </button>
                                {levels ? (
                                    <SegmentedControl<ScopeLevel>
                                        size="sm"
                                        className="me-3 shrink-0"
                                        aria-label={t("apiKeys.scopes.levelOf", { group: area.title })}
                                        value={levelOf(levels, selected, expand)}
                                        onValueChange={(level) =>
                                            onChange(withLevel(selected, levels, level))
                                        }
                                        options={[
                                            { value: "none", label: t("apiKeys.scopes.level.none") },
                                            { value: "read", label: t("apiKeys.scopes.level.read") },
                                            { value: "write", label: t("apiKeys.scopes.level.write") }
                                        ]}
                                    />
                                ) : null}
                                {quick ? (
                                    <span className="me-3 flex shrink-0 items-center gap-2 py-1">
                                        {appChoice(area.scopes, effective, traits) === "custom" ? (
                                            <span className={settingType.hint}>{t("apiKeys.scopes.custom")}</span>
                                        ) : null}
                                        {choiceControl(area.scopes, t("apiKeys.scopes.quickOf", { group: area.title }), {
                                            full: t("apiKeys.scopes.quick.full"),
                                            read: t("apiKeys.scopes.quick.read"),
                                            none: t("apiKeys.scopes.quick.none")
                                        })}
                                    </span>
                                ) : null}
                            </div>

                            {expanded && (
                                <div className="flex flex-col gap-2 px-3 pb-3 ps-9">
                                    {parts.length < 2
                                        ? shown.map(scopeRow)
                                        : parts.map((part) => {
                                              const title = domainTitle(part.domain);
                                              const writes = part.scopes.some(traits.isWrite);
                                              const reads = part.scopes.some((scope) => !traits.isWrite(scope));
                                              const control = part.domain !== "" && writes && reads && !needle;
                                              return (
                                                  <div key={part.domain || "-"} className="flex min-w-0 flex-col gap-2">
                                                      <div className="flex min-w-0 flex-wrap items-center gap-2 border-b border-border pb-1 pt-1">
                                                          <span
                                                              className={cn(settingType.small, "min-w-0 flex-1 truncate font-medium uppercase text-muted-foreground")}
                                                              title={title}
                                                          >
                                                              {title}
                                                          </span>
                                                          {control
                                                              ? choiceControl(part.scopes, t("apiKeys.scopes.domainOf", { group: title }), {
                                                                    full: t("apiKeys.scopes.domainLevel.edit"),
                                                                    read: t("apiKeys.scopes.domainLevel.view"),
                                                                    none: t("apiKeys.scopes.domainLevel.none")
                                                                })
                                                              : null}
                                                      </div>
                                                      {part.scopes.map(scopeRow)}
                                                  </div>
                                              );
                                          })}
                                </div>
                            )}
                        </div>
                    );
                })}
                {areas.every((area) => area.scopes.every((scope) => !matches(scope))) && (
                    <div className="flex items-center justify-between gap-2 px-3 py-3">
                        <p className={cn(settingType.body, "text-muted-foreground")}>
                            {t("apiKeys.scopes.noMatch")}
                        </p>
                        <Button size="sm" variant="ghost" onClick={() => setSearch("")}>
                            {t("apiKeys.scopes.clear")}
                        </Button>
                    </div>
                )}
            </div>
        </div>
    );
}
