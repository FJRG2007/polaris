"use client";

/**
 * The menu both model pickers open: Chat's and Code's list different things,
 * and a person finds a model the same way in either.
 *
 * A search on top, the providers down the side (one press narrows the list to
 * one), and on every row what tells two models apart: the maker's mark, whether
 * it thinks and reads images, its window and its price. A star keeps a model at
 * hand. Until something is typed each provider shows its first few models and a
 * way to the rest, so a catalog of thousands opens on what is used.
 *
 * It draws and narrows; what a provider is, how a search ranks and what a pick
 * means are the caller's.
 */

import Link from "next/link";
import { cn, MenuSearch, refocusMenuSearch } from "@polaris/ui";
import {
    ArrowDownUp,
    ArrowDownWideNarrow,
    Brain,
    Check,
    ChevronLeft,
    ChevronDown,
    ChevronRight,
    History,
    Image as ImageIcon,
    LayoutGrid,
    Settings2,
    Shuffle,
    Star,
    Store
} from "lucide-react";
import {
    useEffect,
    useMemo,
    useRef,
    useState,
    type KeyboardEvent,
    type ReactElement,
    type ReactNode
} from "react";
import { useDisplayFormat } from "@/components/display-format";
import { SourceOrderList } from "@/components/polar/elements/source-order";
import { useLocale, useTranslations } from "@/components/i18n/i18n-provider";
import { usePickerPrefs } from "@/components/polar/elements/use-picker-prefs";
import { SourceProblemNotes } from "@/components/polar/elements/source-problem-notes";
import {
    SheetMenu,
    SheetMenuContent,
    SheetMenuItem,
    SheetMenuLabel,
    SheetMenuSeparator,
    SheetMenuTrigger
} from "@/components/polar/elements/sheet-menu";
import * as model from "@/lib/polar/model-facts";
import { favoriteKey } from "@/lib/polar/picker-order";
import { MARKETPLACE_PATH } from "@/lib/marketplace/address";
import type { SourceProblem } from "@/lib/polar/source-problems";

/** One model of one provider. */
export interface PickerRow {
    /** Its group's key. */
    readonly source: string;
    /** Null for a source's own default. */
    readonly model: string | null;
    readonly name: string;
    readonly facts?: model.ModelFacts;
    /** Whose mark the row draws; none for a source's own default. */
    readonly mark?: () => ReactNode;
}

/** A provider, a plan or a key, with its models. */
export interface PickerGroup<R extends PickerRow = PickerRow> {
    readonly key: string;
    readonly title: string;
    /** Whose it is: the account, the machine, the deployment. */
    readonly detail?: string | null;
    readonly mark: (className: string) => ReactNode;
    /** Lines under the heading. */
    readonly notes?: readonly string[];
    /** Why nothing here can be picked, when nothing can. */
    readonly blocked?: string;
    /** A plan pays for it, so no price per token is shown. */
    readonly included?: boolean;
    readonly models: readonly R[];
}

/** A choice the menu opens in place of the list: the effort, who pays. */
export interface PickerPanel {
    readonly key: string;
    readonly title: string;
    /** What is picked now, beside the title. */
    readonly current: string;
    readonly intro?: string;
    readonly options: readonly {
        readonly key: string;
        readonly label: string;
        readonly badge?: { readonly text: string; readonly tone: "primary" | "warning" };
        readonly picked: boolean;
        readonly onPick: () => void;
    }[];
}

export interface PickerAutomatic {
    readonly picked: boolean;
    readonly hint: string;
    readonly onPick: () => void;
    readonly routes?: readonly {
        readonly key: string;
        readonly label: string;
        readonly picked: boolean;
        readonly onPick: () => void;
    }[];
}

/** Rows drawn at first, and added each time the end of the list comes into
 *  view: a menu only ever shows a screenful of a catalog. */
export const MODELS_PAGE = 60;
/** What each provider shows before it is opened, when there are several. */
export const PREVIEW_ROWS = 5;
/** Few enough models that the menu fits them instead of keeping its height. */
const SHORT_LIST = 8;

/** The groups, cut to the first `limit` models in their order. */
export function firstModels<T extends { models: readonly unknown[] }>(
    groups: readonly T[],
    limit: number
): { shown: T[]; more: boolean } {
    const shown: T[] = [];
    let left = limit;
    for (const entry of groups) {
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

/** Each group's first rows, and the picked one wherever it sits. */
function previewOf<R extends PickerRow>(
    groups: readonly PickerGroup<R>[],
    picked: string | null
): PickerGroup<R>[] {
    return groups.map((group) => ({
        ...group,
        models: group.models.filter(
            (row, index) => index < PREVIEW_ROWS || favoriteKey(row.source, row.model) === picked
        )
    }));
}

/** The foot of the list: draws the next page once it comes near the view, and
 *  stays an item for whoever moves with the keyboard. */
function MoreModels({ onMore, label }: { onMore: () => void; label: string }) {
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

function Mark({ on }: { on: boolean }) {
    return (
        <Check className={cn("size-3.5 shrink-0 text-primary", !on && "opacity-0")} aria-hidden />
    );
}

/**
 * Automatic as one row, laid out like a model's: its variants open under it
 * from the chevron, or with the arrow keys, and the row names the one chosen.
 * Mounted with the menu's list, so it starts closed every time.
 */
function AutomaticRows({ automatic }: { automatic: PickerAutomatic }) {
    const t = useTranslations("polar");
    const [open, setOpen] = useState(false);
    const routes = automatic.routes ?? [];
    const chosen = routes.find((route) => route.picked);
    const name = chosen?.label ?? t("picker.automatic");
    const toggle = t(open ? "picker.hideVariants" : "picker.showVariants");
    const onKeyDown = (event: KeyboardEvent<HTMLElement>) => {
        if (routes.length === 0) return;
        if (event.key !== "ArrowRight" && event.key !== "ArrowLeft") return;
        event.preventDefault();
        setOpen(event.key === "ArrowRight");
    };
    return (
        <>
            <div className="relative">
                <SheetMenuItem
                    // Picking the row keeps a chosen variant as it is.
                    onSelect={chosen?.onPick ?? automatic.onPick}
                    onKeyDown={onKeyDown}
                    aria-current={automatic.picked || Boolean(chosen)}
                    aria-expanded={routes.length > 0 ? open : undefined}
                    className="w-full items-start pe-9 [@media(pointer:coarse)]:pe-12"
                >
                    <Shuffle className="mt-0.5 size-3.5 shrink-0 text-primary" aria-hidden />
                    <span className="flex min-w-0 flex-1 flex-col">
                        <span className="flex min-w-0 items-center gap-2">
                            <span className="min-w-0 truncate" title={name}>
                                {name}
                            </span>
                            {automatic.picked || chosen ? <Mark on /> : null}
                        </span>
                        {chosen ? null : (
                            <span className="text-xs text-muted-foreground">{automatic.hint}</span>
                        )}
                    </span>
                </SheetMenuItem>
                {routes.length > 0 ? (
                    <button
                        type="button"
                        title={toggle}
                        aria-label={toggle}
                        aria-expanded={open}
                        tabIndex={-1}
                        onClick={(event) => {
                            setOpen((value) => !value);
                            refocusMenuSearch(event.currentTarget);
                        }}
                        className="absolute inset-y-0 end-0 grid w-8 place-items-center rounded-md text-muted-foreground hover:text-foreground [@media(pointer:coarse)]:w-11"
                    >
                        <ChevronDown
                            className={cn("size-3.5 transition-transform", open && "rotate-180")}
                            aria-hidden
                        />
                    </button>
                ) : null}
            </div>
            {open ? (
                <>
                    {chosen ? (
                        <VariantRow label={t("picker.automatic")} onPick={automatic.onPick} />
                    ) : null}
                    {routes.map((route) => (
                        <VariantRow
                            key={route.key}
                            label={route.label}
                            picked={route.picked}
                            onPick={route.onPick}
                        />
                    ))}
                </>
            ) : null}
        </>
    );
}

/** One variant, its name under the other rows' names. */
function VariantRow({
    label,
    picked = false,
    onPick
}: {
    label: string;
    picked?: boolean;
    onPick: () => void;
}) {
    return (
        <SheetMenuItem onSelect={onPick} aria-current={picked} className="pe-9">
            <span className="size-3.5 shrink-0" aria-hidden />
            <span className="flex min-w-0 flex-1 items-center gap-2">
                <span className="min-w-0 truncate" title={label}>
                    {label}
                </span>
                {picked ? <Mark on /> : null}
            </span>
        </SheetMenuItem>
    );
}

/** What sets a model apart, in columns that line up down the list. */
function Facts({ row, included }: { row: PickerRow; included: boolean }) {
    const t = useTranslations("polar");
    const locale = useLocale();
    const { numberLocale } = useDisplayFormat();
    const { facts } = row;
    if (!facts) return null;
    const context = model.contextLabel(facts, locale);
    const free = !included && model.isFree(facts);
    const price = included ? null : model.priceLabel(facts, numberLocale);
    return (
        <span className="flex shrink-0 items-center gap-2 text-xs text-muted-foreground tabular-nums">
            <span className="hidden w-8 items-center justify-end gap-1 sm:flex">
                {facts.reasoning ? (
                    <span title={t("picker.facts.reasoning")}>
                        <Brain className="size-3.5" aria-hidden />
                    </span>
                ) : null}
                {facts.images ? (
                    <span title={t("picker.facts.images")}>
                        <ImageIcon className="size-3.5" aria-hidden />
                    </span>
                ) : null}
            </span>
            <span
                className="sm:w-11 sm:text-end"
                title={context ? t("picker.facts.context", { count: context }) : undefined}
            >
                {context}
            </span>
            <span
                className="sm:w-24 sm:text-end"
                title={price ? t("picker.facts.price") : undefined}
            >
                {included ? t("picker.facts.included") : free ? t("picker.filters.free") : price}
            </span>
        </span>
    );
}

/** One of the buttons down the side. */
function RailButton({
    on,
    title,
    onPress,
    children
}: {
    on: boolean;
    title: string;
    onPress: () => void;
    children: ReactNode;
}) {
    const ref = useRef<HTMLButtonElement | null>(null);
    useEffect(() => {
        if (on) ref.current?.scrollIntoView?.({ block: "nearest", inline: "nearest" });
    }, [on]);
    const move = (event: KeyboardEvent<HTMLButtonElement>) => {
        const step = { ArrowDown: 1, ArrowRight: 1, ArrowUp: -1, ArrowLeft: -1 }[event.key];
        // The menu around it would take the arrows and letters for its own.
        if (event.key !== "Escape" && event.key !== "Tab") event.stopPropagation();
        if (!step) return;
        event.preventDefault();
        const all = [...(event.currentTarget.parentElement?.querySelectorAll("button") ?? [])];
        const next = all[(all.indexOf(event.currentTarget) + step + all.length) % all.length];
        next?.focus();
        next?.click();
    };
    return (
        <button
            ref={ref}
            type="button"
            title={title}
            aria-label={title}
            aria-pressed={on}
            tabIndex={on ? 0 : -1}
            {...(on ? { "data-menu-control": "" } : {})}
            onKeyDown={move}
            onClick={(event) => {
                onPress();
                // A press of the mouse goes on typing; the keyboard stays on
                // the side it is moving along.
                if (event.detail > 0) refocusMenuSearch(event.currentTarget);
            }}
            className={cn(
                "grid size-8 shrink-0 place-items-center rounded-md text-muted-foreground outline-none transition-colors hover:bg-option-hover hover:text-foreground focus-visible:ring-1 focus-visible:ring-ring [@media(pointer:coarse)]:size-11",
                on && "bg-option-hover text-foreground"
            )}
        >
            {children}
        </button>
    );
}

/** A small switch above the list. */
function Chip({
    on,
    onPress,
    children
}: {
    on: boolean;
    onPress: () => void;
    children: ReactNode;
}) {
    return (
        <button
            type="button"
            aria-pressed={on}
            data-menu-control=""
            onKeyDown={(event) => {
                if (event.key !== "Escape" && event.key !== "Tab") event.stopPropagation();
            }}
            onClick={(event) => {
                onPress();
                if (event.detail > 0) refocusMenuSearch(event.currentTarget);
            }}
            className={cn(
                "inline-flex h-6 shrink-0 items-center gap-1 rounded-full border border-border px-2 text-xs text-muted-foreground outline-none transition-colors hover:bg-option-hover hover:text-foreground focus-visible:ring-1 focus-visible:ring-ring [@media(pointer:coarse)]:h-9 [@media(pointer:coarse)]:px-3",
                on && "border-primary/40 bg-primary/10 text-foreground"
            )}
        >
            {children}
        </button>
    );
}

/** A panel drawn in place of the list, with a way back. */
function Panel({
    title,
    intro,
    onBack,
    children
}: {
    title: string;
    intro?: string;
    onBack: () => void;
    children: ReactNode;
}) {
    return (
        <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain p-1">
            <SheetMenuItem
                onSelect={(event) => {
                    event.preventDefault();
                    onBack();
                }}
            >
                <ChevronLeft className="size-3.5 shrink-0 rtl:rotate-180" aria-hidden />
                <span className="min-w-0 truncate font-medium" title={title}>
                    {title}
                </span>
            </SheetMenuItem>
            {intro ? <p className="px-2 pt-1 pb-2 text-xs text-muted-foreground">{intro}</p> : null}
            {children}
        </div>
    );
}

const FAVORITES = "favorites";
const SORT = "sort";
const ORDER = "order";

export function ModelPickerMenu<R extends PickerRow>({
    trigger,
    title,
    disabled,
    open,
    onOpenChange,
    groups,
    find,
    picked,
    onPick,
    extra,
    automatic = null,
    panels = [],
    problems = null,
    only = null,
    note = null
}: {
    /** The button it hangs off. */
    trigger: ReactElement;
    title: string;
    disabled?: boolean;
    open?: boolean;
    onOpenChange?: (open: boolean) => void;
    /** Every provider, in the person's own order. */
    groups: readonly PickerGroup<R>[];
    /** The groups that match what was typed, best first. */
    find: (query: string) => readonly PickerGroup<R>[];
    /** The picked model, as `favoriteKey` writes it. */
    picked: string | null;
    onPick: (row: R) => void;
    /** Rows under a search's results: a model id nobody lists. */
    extra?: (query: string) => ReactNode;
    automatic?: PickerAutomatic | null;
    panels?: readonly PickerPanel[];
    problems?: readonly SourceProblem[] | null;
    /** Set when the caller narrowed the list to one provider. */
    only?: { readonly name: string; readonly onClear?: () => void } | null;
    /** Drawn above the menu's own links: what is left to spend. */
    note?: ReactNode;
}) {
    const t = useTranslations("polar");
    const { prefs, setOrder, toggleStar, failed } = usePickerPrefs();
    const [query, setQuery] = useState("");
    const [scope, setScope] = useState<string | null>(null);
    const [filters, setFilters] = useState<readonly model.ModelFilter[]>([]);
    const [sort, setSort] = useState<model.ModelSort>("suggested");
    const [panel, setPanel] = useState<string | null>(null);
    const [limit, setLimit] = useState(MODELS_PAGE);
    const list = useRef<HTMLDivElement | null>(null);
    // A new list starts at its top.
    useEffect(() => {
        setLimit(MODELS_PAGE);
        if (list.current) list.current.scrollTop = 0;
    }, [query, scope, filters, sort]);

    const searching = query.trim().length > 0;
    const several = groups.length > 1 && !only;
    const starred = useMemo(() => new Set(prefs.favorites), [prefs.favorites]);
    const titles = useMemo(() => new Map(groups.map((group) => [group.key, group])), [groups]);
    const everyRow = useMemo(() => groups.flatMap((group) => group.models), [groups]);
    const useful = useMemo(() => model.usefulFilters(everyRow), [everyRow]);
    const byKey = useMemo(
        () => new Map(everyRow.map((row) => [favoriteKey(row.source, row.model), row])),
        [everyRow]
    );
    /** The rows of these keys that can be picked here, in their order. */
    const rowsOf = (keys: readonly string[]): R[] =>
        keys.flatMap((key) => {
            const row = byKey.get(key);
            return row && !titles.get(row.source)?.blocked ? [row] : [];
        });
    const favorites = rowsOf(prefs.favorites);
    const recent = rowsOf(prefs.recent.map((pick) => favoriteKey(pick.source, pick.model))).filter(
        (row) => !starred.has(favoriteKey(row.source, row.model))
    );

    const found = useMemo(() => {
        const matches = (searching ? find(query) : groups)
            .filter((group) => scope === null || scope === FAVORITES || group.key === scope)
            .map((group) => ({
                ...group,
                models: model.filterModels(
                    scope === FAVORITES
                        ? group.models.filter((row) =>
                              starred.has(favoriteKey(row.source, row.model))
                          )
                        : group.models,
                    filters
                )
            }))
            .filter((group) => group.models.length > 0);
        return matches;
    }, [searching, find, query, groups, scope, filters, starred]);
    // The whole list as it opens: a few rows of each, and the shortcuts on top.
    const home = !searching && scope === null && filters.length === 0 && sort === "suggested";
    const { shown, more } = useMemo(
        () =>
            firstModels(
                home && several
                    ? previewOf(found, picked)
                    : sort === "suggested"
                      ? found
                      : [
                            {
                                key: SORT,
                                title: "",
                                mark: () => null,
                                models: model.sortModels(
                                    found.flatMap((group) => group.models),
                                    sort
                                )
                            } as PickerGroup<R>
                        ],
                limit
            ),
        [found, home, several, picked, sort, limit]
    );
    const added = searching && scope !== FAVORITES ? (extra?.(query) ?? null) : null;
    const reset = () => {
        setQuery("");
        setScope(null);
        setFilters([]);
        setSort("suggested");
        setPanel(null);
        setLimit(MODELS_PAGE);
    };
    const opened = panels.find((entry) => entry.key === panel);

    /** One model. `named` says whose it is, where no heading does. */
    const line = (row: R, named: boolean, prefix: string) => {
        const key = favoriteKey(row.source, row.model);
        const owner = titles.get(row.source);
        const star = starred.has(key);
        const starTitle = t(star ? "picker.unstar" : "picker.star", { model: row.name });
        return (
            <div key={`${prefix}${key}`} className="group/model relative">
                <SheetMenuItem
                    disabled={Boolean(owner?.blocked)}
                    onSelect={() => onPick(row)}
                    aria-current={key === picked}
                    className="w-full pe-9 [@media(pointer:coarse)]:pe-12"
                >
                    {row.mark?.()}
                    <span className="flex min-w-0 flex-1 flex-col sm:flex-row sm:items-center sm:gap-2">
                        <span className="flex min-w-0 flex-1 items-center gap-2">
                            <span
                                className="min-w-0 truncate"
                                title={
                                    owner && named
                                        ? `${row.name} - ${owner.blocked ?? owner.title}`
                                        : row.name
                                }
                            >
                                {row.name}
                            </span>
                            {named && owner ? (
                                <span className="max-w-[45%] shrink-0 truncate text-xs text-muted-foreground">
                                    {/* A sorted list has no headings, so the row says why. */}
                                    {owner.blocked ?? owner.title}
                                </span>
                            ) : null}
                            {key === picked ? <Mark on /> : null}
                        </span>
                        <Facts row={row} included={owner?.included === true} />
                    </span>
                </SheetMenuItem>
                <button
                    type="button"
                    title={starTitle}
                    aria-label={starTitle}
                    aria-pressed={star}
                    tabIndex={-1}
                    onClick={(event) => {
                        toggleStar(key);
                        refocusMenuSearch(event.currentTarget);
                    }}
                    className={cn(
                        "absolute inset-y-0 end-0 grid w-8 place-items-center rounded-md text-muted-foreground opacity-0 transition-opacity hover:text-foreground focus-visible:opacity-100 group-hover/model:opacity-100 group-focus-within/model:opacity-100 [@media(pointer:coarse)]:w-11 [@media(pointer:coarse)]:opacity-60",
                        star && "text-warning-ink opacity-100 [@media(pointer:coarse)]:opacity-100"
                    )}
                >
                    <Star className={cn("size-3.5", star && "fill-current")} aria-hidden />
                </button>
            </div>
        );
    };

    /** Alt+S stars the row the keyboard is on, which has no other way there. */
    const onKeyDownCapture = (event: KeyboardEvent<HTMLDivElement>) => {
        if (!event.altKey || event.code !== "KeyS") return;
        const button = (event.target as HTMLElement)
            .closest(".group\\/model")
            ?.querySelector<HTMLButtonElement>("button[aria-pressed]");
        if (!button) return;
        event.preventDefault();
        event.stopPropagation();
        button.click();
    };

    const footer = (icon: ReactNode, label: string, onSelect?: () => void, href?: string) => (
        <SheetMenuItem
            asChild={Boolean(href)}
            title={label}
            onSelect={
                onSelect
                    ? (event) => {
                          event.preventDefault();
                          onSelect();
                      }
                    : undefined
            }
            className="w-auto shrink-0 justify-center px-2"
        >
            {href ? (
                <Link href={href} aria-label={label}>
                    {icon}
                </Link>
            ) : (
                <>
                    {icon}
                    <span className="sr-only">{label}</span>
                </>
            )}
        </SheetMenuItem>
    );

    return (
        <SheetMenu
            open={open}
            onOpenChange={(next) => {
                onOpenChange?.(next);
                if (!next) reset();
            }}
        >
            <SheetMenuTrigger disabled={disabled}>{trigger}</SheetMenuTrigger>
            <SheetMenuContent
                fill
                title={title}
                align="start"
                className={cn(
                    "flex w-[min(35rem,calc(100vw-2rem))] flex-col overflow-hidden p-0",
                    // A height that does not follow the results: hanging above
                    // its button, a shrinking menu moves the field being typed in.
                    everyRow.length > SHORT_LIST
                        ? "h-[min(28rem,var(--radix-dropdown-menu-content-available-height))]"
                        : "max-h-[min(28rem,var(--radix-dropdown-menu-content-available-height))]"
                )}
                // Escape empties the search first, and closes once it is empty.
                onEscapeKeyDown={(event) => {
                    if (panel) {
                        event.preventDefault();
                        setPanel(null);
                    } else if (query) {
                        event.preventDefault();
                        setQuery("");
                    }
                }}
            >
                <div className="flex min-h-0 flex-1 flex-col" onKeyDownCapture={onKeyDownCapture}>
                    {opened ? (
                        <Panel
                            title={opened.title}
                            intro={opened.intro}
                            onBack={() => setPanel(null)}
                        >
                            {opened.options.map((option) => (
                                <SheetMenuItem
                                    key={option.key}
                                    role="menuitemradio"
                                    aria-checked={option.picked}
                                    onSelect={option.onPick}
                                >
                                    <span className="min-w-0 truncate" title={option.label}>
                                        {option.label}
                                    </span>
                                    {option.badge ? (
                                        <span
                                            className={cn(
                                                "shrink-0 rounded px-1.5 py-0.5 text-[10px]",
                                                option.badge.tone === "primary"
                                                    ? "bg-primary/10 text-primary"
                                                    : "bg-warning-soft text-warning-ink"
                                            )}
                                        >
                                            {option.badge.text}
                                        </span>
                                    ) : null}
                                    <span className="ms-auto">
                                        <Mark on={option.picked} />
                                    </span>
                                </SheetMenuItem>
                            ))}
                        </Panel>
                    ) : panel === SORT ? (
                        <Panel title={t("picker.sortBy")} onBack={() => setPanel(null)}>
                            {model.MODEL_SORTS.map((entry) => (
                                <SheetMenuItem
                                    key={entry}
                                    role="menuitemradio"
                                    aria-checked={sort === entry}
                                    onSelect={(event) => {
                                        event.preventDefault();
                                        setSort(entry);
                                        setPanel(null);
                                    }}
                                >
                                    <span className="min-w-0 flex-1 truncate">
                                        {t(`picker.sorts.${entry}`)}
                                    </span>
                                    <Mark on={sort === entry} />
                                </SheetMenuItem>
                            ))}
                        </Panel>
                    ) : panel === ORDER ? (
                        <Panel title={t("picker.order")} onBack={() => setPanel(null)}>
                            <SourceOrderList
                                entries={groups.map((group) => ({
                                    key: group.key,
                                    name: [group.title, group.detail].filter(Boolean).join(" - "),
                                    icon: group.mark("size-3.5 shrink-0")
                                }))}
                                order={prefs.order}
                                onOrder={setOrder}
                            />
                            {failed === "order" ? (
                                <p role="alert" className="px-2 pb-1 text-xs text-danger-ink">
                                    {t("picker.orderFailed")}
                                </p>
                            ) : null}
                        </Panel>
                    ) : (
                        <>
                            {everyRow.length > 0 ? (
                                <MenuSearch
                                    value={query}
                                    onChange={setQuery}
                                    placeholder={t("picker.search")}
                                    className="shrink-0 px-3 py-2"
                                    onSubmit={() =>
                                        list.current
                                            ?.querySelector<HTMLElement>(
                                                "[role='menuitem']:not([data-disabled]), button:not(:disabled):not([aria-pressed])"
                                            )
                                            ?.click()
                                    }
                                />
                            ) : null}
                            {failed === "star" ? (
                                <p role="alert" className="shrink-0 px-3 py-1.5 text-xs text-danger-ink">
                                    {t("picker.starFailed")}
                                </p>
                            ) : null}
                            {only ? (
                                <div className="flex min-w-0 shrink-0 flex-wrap items-center justify-between gap-2 px-3 py-1.5 text-xs text-muted-foreground">
                                    <span className="min-w-0 truncate" title={only.name}>
                                        {t("picker.onlyProvider", { name: only.name })}
                                    </span>
                                    {only.onClear ? (
                                        <button
                                            type="button"
                                            className="shrink-0 rounded text-primary hover:underline"
                                            onClick={(event) => {
                                                event.preventDefault();
                                                only.onClear?.();
                                            }}
                                        >
                                            {t("picker.showAll")}
                                        </button>
                                    ) : null}
                                </div>
                            ) : null}
                            <div className="flex min-h-0 flex-1 flex-col sm:flex-row">
                                {several ? (
                                    <div
                                        role="toolbar"
                                        aria-label={t("picker.providers")}
                                        className="flex shrink-0 gap-0.5 overflow-auto overscroll-contain border-border p-1 [scrollbar-width:none] max-sm:border-b sm:flex-col sm:border-e"
                                    >
                                        <RailButton
                                            on={scope === null}
                                            title={t("picker.allProviders")}
                                            onPress={() => setScope(null)}
                                        >
                                            <LayoutGrid className="size-4" aria-hidden />
                                        </RailButton>
                                        <RailButton
                                            on={scope === FAVORITES}
                                            title={t("picker.favorites")}
                                            onPress={() => setScope(FAVORITES)}
                                        >
                                            <Star className="size-4" aria-hidden />
                                        </RailButton>
                                        {groups.map((group) => (
                                            <RailButton
                                                key={group.key}
                                                on={scope === group.key}
                                                title={[group.title, group.detail]
                                                    .filter(Boolean)
                                                    .join(" - ")}
                                                onPress={() => setScope(group.key)}
                                            >
                                                {group.mark("size-4 shrink-0")}
                                            </RailButton>
                                        ))}
                                    </div>
                                ) : null}
                                <div className="flex min-h-0 min-w-0 flex-1 flex-col">
                                    {useful.length > 0 ? (
                                        <div className="flex shrink-0 items-center gap-1 overflow-x-auto px-2 py-1.5 [scrollbar-width:none]">
                                            {useful.map((filter) => (
                                                <Chip
                                                    key={filter}
                                                    on={filters.includes(filter)}
                                                    onPress={() =>
                                                        setFilters((current) =>
                                                            current.includes(filter)
                                                                ? current.filter(
                                                                      (entry) => entry !== filter
                                                                  )
                                                                : [...current, filter]
                                                        )
                                                    }
                                                >
                                                    {t(`picker.filters.${filter}`)}
                                                </Chip>
                                            ))}
                                            <span className="ms-auto shrink-0 ps-1">
                                                <Chip
                                                    on={sort !== "suggested"}
                                                    onPress={() => setPanel(SORT)}
                                                >
                                                    <ArrowDownWideNarrow
                                                        className="size-3.5"
                                                        aria-hidden
                                                    />
                                                    {t(`picker.sorts.${sort}`)}
                                                </Chip>
                                            </span>
                                        </div>
                                    ) : null}
                                    <div
                                        ref={list}
                                        className="min-h-0 flex-1 overflow-y-auto overscroll-contain p-1"
                                    >
                                        {home ? <SourceProblemNotes problems={problems} /> : null}
                                        {home && !only && automatic ? (
                                            <>
                                                <AutomaticRows automatic={automatic} />
                                                <SheetMenuSeparator />
                                            </>
                                        ) : null}
                                        {home && !only && favorites.length > 0 ? (
                                            <>
                                                <SheetMenuLabel className="flex items-center gap-1.5">
                                                    <Star
                                                        className="size-3.5 shrink-0"
                                                        aria-hidden
                                                    />
                                                    {t("picker.favorites")}
                                                </SheetMenuLabel>
                                                {favorites.map((row) =>
                                                    line(row, several, "star-")
                                                )}
                                                <SheetMenuSeparator />
                                            </>
                                        ) : null}
                                        {home && !only && recent.length > 0 ? (
                                            <>
                                                <SheetMenuLabel className="flex items-center gap-1.5">
                                                    <History
                                                        className="size-3.5 shrink-0"
                                                        aria-hidden
                                                    />
                                                    {t("picker.recent")}
                                                </SheetMenuLabel>
                                                {recent.map((row) => line(row, several, "recent-"))}
                                                <SheetMenuSeparator />
                                            </>
                                        ) : null}
                                        {shown.map((group) => {
                                            const whole = titles.get(group.key)?.models.length ?? 0;
                                            return (
                                                <div key={group.key} data-source={group.key}>
                                                    {group.title ? (
                                                        <SheetMenuLabel className="flex min-w-0 items-center gap-1.5">
                                                            {group.mark("size-3.5 shrink-0")}
                                                            <span
                                                                className="min-w-0 truncate"
                                                                title={group.title}
                                                            >
                                                                {group.title}
                                                            </span>
                                                            {group.detail ? (
                                                                <span
                                                                    className="min-w-0 truncate text-xs font-normal text-muted-foreground"
                                                                    title={group.detail}
                                                                >
                                                                    {group.detail}
                                                                </span>
                                                            ) : null}
                                                        </SheetMenuLabel>
                                                    ) : null}
                                                    {group.notes?.map((note) => (
                                                        <p
                                                            key={note}
                                                            className="px-2 pb-1 text-xs text-muted-foreground"
                                                        >
                                                            {note}
                                                        </p>
                                                    ))}
                                                    {group.blocked ? (
                                                        <p
                                                            data-unavailable
                                                            className="px-2 pb-1 text-xs text-muted-foreground"
                                                        >
                                                            {group.blocked}
                                                        </p>
                                                    ) : null}
                                                    {group.models.map((row) =>
                                                        line(row, group.key === SORT && several, "")
                                                    )}
                                                    {home &&
                                                    several &&
                                                    whole > group.models.length ? (
                                                        <SheetMenuItem
                                                            onSelect={(event) => {
                                                                event.preventDefault();
                                                                setScope(group.key);
                                                            }}
                                                            className="text-xs text-muted-foreground"
                                                        >
                                                            <span className="min-w-0 truncate">
                                                                {t("picker.allOf", {
                                                                    count: whole
                                                                })}
                                                            </span>
                                                            <ChevronRight
                                                                className="size-3.5 shrink-0 rtl:rotate-180"
                                                                aria-hidden
                                                            />
                                                        </SheetMenuItem>
                                                    ) : null}
                                                </div>
                                            );
                                        })}
                                        {added}
                                        {!home && found.length === 0 && !added ? (
                                            <p className="px-2 py-6 text-center text-xs text-muted-foreground">
                                                {scope === FAVORITES && favorites.length === 0
                                                    ? t("picker.noFavorites")
                                                    : t("picker.noMatch")}
                                            </p>
                                        ) : null}
                                        {more ? (
                                            <MoreModels
                                                onMore={() =>
                                                    setLimit((current) => current + MODELS_PAGE)
                                                }
                                                label={t("picker.more")}
                                            />
                                        ) : null}
                                    </div>
                                </div>
                            </div>
                            <div className="flex shrink-0 items-center gap-0.5 border-t border-border p-1">
                                <div className="flex min-w-0 flex-1 flex-wrap items-center gap-0.5">
                                    {panels.map((entry) => (
                                        <SheetMenuItem
                                            key={entry.key}
                                            onSelect={(event) => {
                                                event.preventDefault();
                                                setPanel(entry.key);
                                            }}
                                            className="w-auto min-w-0 max-w-full"
                                        >
                                            <span className="min-w-0 truncate" title={entry.title}>
                                                {entry.title}
                                            </span>
                                            <span
                                                className="min-w-0 truncate text-xs text-muted-foreground"
                                                title={entry.current}
                                            >
                                                {entry.current}
                                            </span>
                                            <ChevronRight
                                                className="size-3.5 shrink-0 text-muted-foreground rtl:rotate-180"
                                                aria-hidden
                                            />
                                        </SheetMenuItem>
                                    ))}
                                </div>
                                {note}
                                {several
                                    ? footer(
                                          <ArrowDownUp className="size-3.5" aria-hidden />,
                                          t("picker.order"),
                                          () => setPanel(ORDER)
                                      )
                                    : null}
                                {footer(
                                    <Store className="size-3.5" aria-hidden />,
                                    t("picker.browse"),
                                    undefined,
                                    MARKETPLACE_PATH
                                )}
                                {footer(
                                    <Settings2 className="size-3.5" aria-hidden />,
                                    t("picker.manage"),
                                    undefined,
                                    "/polar/settings/providers"
                                )}
                            </div>
                        </>
                    )}
                </div>
            </SheetMenuContent>
        </SheetMenu>
    );
}
