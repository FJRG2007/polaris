"use client";

/**
 * The marketplace's one view: the models, searched and filtered by the
 * server, laid out to compare limits and prices side by side. Every column the
 * database stores is sortable (`MARKET_SORTS`), so a sort holds across every
 * page rather than only the rows already loaded. A figure no source published
 * is a dash, never a guess. A row opens the model's drawer, which holds every
 * figure and action, so a column dropped for room is never out of reach.
 *
 * Columns size to their content and fill the width they are given. When the
 * table is narrower than its columns need, the least telling ones are dropped,
 * lowest priority first (`visibleColumns`), before the table ever scrolls
 * sideways.
 */

import type { ReactNode, RefObject } from "react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { cn, settingType, Skeleton } from "@polaris/ui";
import type { MarketItem } from "@/lib/marketplace/picks";
import { IntegrationLogo } from "@/components/logos";
import { ArrowDown, ArrowUp, ArrowUpDown } from "lucide-react";
import { useLocale, useTranslations } from "@/components/i18n/i18n-provider";
import { list, MakerLogo, marketLogoSlug, price } from "@/components/polar/model-market-card";
import type { MarketSort, MarketSortBy } from "@/lib/marketplace/search";
import type { PlaceOrderChoice } from "@/components/model-catalog/model-catalog";
import type { PlaceOrder } from "@/lib/marketplace/place-order";
import { VirtualTableBody } from "@/components/paged-list/virtual-table-body";

type MarketKey = Parameters<ReturnType<typeof useTranslations<"modelMarket">>>[0];

/** A row's height before it is measured. */
const ROW_ESTIMATE = 44;
/** Rows drawn while the first answer is on the way. */
const SKELETON_ROWS = 8;
/** Provider marks drawn in a row before the count says the rest. */
const PROVIDER_MARKS = 3;

export const DASH = "-";

/** "128K", "1M"; a dash when unpublished. Pure. */
export function compactTokens(value: number | null | undefined, locale: string): string {
    if (value === null || value === undefined) return DASH;
    return new Intl.NumberFormat(locale, { notation: "compact", maximumFractionDigits: 1 }).format(
        value
    );
}

/** The first direction a column sorts in: cheapest first for prices and words A-Z, biggest first for the rest. Pure. */
export function firstDirection(by: MarketSortBy): MarketSort["dir"] {
    return by === "name" ||
        by === "maker" ||
        by === "license" ||
        by === "priceIn" ||
        by === "priceCachedIn" ||
        by === "priceOut"
        ? "asc"
        : "desc";
}

/** What pressing a column's header does: sort by it, flip it, then back to the default order. Pure. */
export function nextSort(current: MarketSort | null, by: MarketSortBy): MarketSort | null {
    const first = firstDirection(by);
    if (!current || current.by !== by) return { by, dir: first };
    if (current.dir === first) return { by, dir: first === "asc" ? "desc" : "asc" };
    return null;
}

/** What pressing the speed header does on a machine: fastest, best, then back to the default order. Pure. */
export function nextPlaceOrder(current: PlaceOrder | null): PlaceOrder | null {
    return current === null ? "fastest" : current === "fastest" ? "best" : null;
}

/** What `visibleColumns` weighs: the room a column needs, and when it gives way. */
export interface ColumnRoom {
    id: string;
    /** Room the column needs, in rem, padding included. */
    rem: number;
    /** Dropped for room in this order, lowest first; absent is never dropped. */
    priority?: number;
}

interface Column extends ColumnRoom {
    sort: MarketSortBy | null;
    /** Numbers line up on the end. */
    numeric?: boolean;
    /** A cell of free text: truncated past this width, with the whole of it on hover. */
    width?: string;
    cell: (model: MarketItem) => { text: string; title?: string };
}

/** The added mark: the first to give way, since the row's button says it too. */
export const ADDED_COLUMN: ColumnRoom = { id: "added", rem: 5.5, priority: 0 };
/** The row's actions (install or open, use or add a key, add or remove), always drawn. */
export const ACTIONS_COLUMN: ColumnRoom = { id: "actions", rem: 19 };

/**
 * The columns that fit `width` pixels: every one while they all fit, else the
 * lowest priorities dropped one at a time until the rest do. A null width (not
 * measured yet, or no layout at all) keeps every column. Pure.
 */
export function visibleColumns<C extends ColumnRoom>(
    columns: readonly C[],
    width: number | null,
    remPx = 16
): C[] {
    if (width === null || width <= 0) return [...columns];
    const room = width / remPx;
    const droppable = columns
        .filter((column) => column.priority !== undefined)
        .sort((a, b) => a.priority! - b.priority!);
    const dropped = new Set<string>();
    let need = columns.reduce((sum, column) => sum + column.rem, 0);
    for (const column of droppable) {
        if (need <= room) break;
        dropped.add(column.id);
        need -= column.rem;
    }
    return columns.filter((column) => !dropped.has(column.id));
}

const useIsomorphicLayoutEffect = typeof window === "undefined" ? useEffect : useLayoutEffect;

/** The element's width, followed as it resizes; null until measured, or where there is no layout. */
function useWidth(element: RefObject<HTMLElement | null>): number | null {
    const [width, setWidth] = useState<number | null>(null);
    useIsomorphicLayoutEffect(() => {
        const node = element.current;
        if (!node || typeof ResizeObserver === "undefined") return;
        const measure = () => setWidth(node.clientWidth || null);
        measure();
        const observer = new ResizeObserver(measure);
        observer.observe(node);
        return () => observer.disconnect();
    }, [element]);
    return width;
}

/** The root font size, so the rem estimates follow the reader's text size. */
function rootRem(): number {
    if (typeof window === "undefined") return 16;
    return Number.parseFloat(window.getComputedStyle(document.documentElement).fontSize) || 16;
}

function known(text: string, title?: string): { text: string; title?: string } {
    return { text, title: title ?? text };
}

/** The words a cell needs, in the reader's language. */
export interface ColumnWords {
    /** The reader's locale, for numbers. */
    locale: string;
    unknown: string;
    /** "120 tokens/s", for the title. */
    tokensPerSec: (count: number) => string;
    /** "120/s", for the cell. */
    perSecond: (count: number) => string;
}

/** The table's columns, in order. Pure apart from the words. */
export function marketColumns(words: ColumnWords): Column[] {
    const or = (text: string | null, title?: string) =>
        text === null ? { text: DASH, title: words.unknown } : known(text, title);
    const tokens = (value: number | null | undefined) =>
        value === null || value === undefined
            ? or(null)
            : known(compactTokens(value, words.locale), value.toLocaleString(words.locale));
    const cost = (value: number | null) => or(value === null ? null : price(value, DASH));
    return [
        {
            id: "model",
            sort: "name",
            width: "max-w-[18rem]",
            rem: 13,
            cell: (model) => known(model.name, `${model.name}\n${model.modelId}`)
        },
        {
            id: "maker",
            sort: "maker",
            width: "max-w-[10rem]",
            rem: 7,
            priority: 9,
            cell: (model) => or(model.maker || null)
        },
        {
            id: "providers",
            sort: null,
            numeric: true,
            rem: 6.5,
            priority: 6,
            cell: (model) => or(model.providers ? String(model.providers) : null)
        },
        {
            id: "context",
            sort: "context",
            numeric: true,
            rem: 5.5,
            priority: 11,
            cell: (model) => tokens(model.contextTokens)
        },
        {
            id: "maxOutput",
            sort: "maxOutput",
            numeric: true,
            rem: 6.5,
            priority: 5,
            cell: (model) => tokens(model.maxOutputTokens)
        },
        {
            id: "maxInput",
            sort: "maxInput",
            numeric: true,
            rem: 6,
            priority: 1,
            cell: (model) => tokens(model.maxInputTokens)
        },
        {
            id: "priceIn",
            sort: "priceIn",
            numeric: true,
            rem: 6,
            priority: 12,
            cell: (model) => cost(model.priceIn)
        },
        {
            id: "priceCachedIn",
            sort: "priceCachedIn",
            numeric: true,
            rem: 6.5,
            priority: 2,
            cell: (model) => cost(model.priceCachedIn)
        },
        {
            id: "priceOut",
            sort: "priceOut",
            numeric: true,
            rem: 6.5,
            priority: 10,
            cell: (model) => cost(model.priceOut)
        },
        {
            id: "speed",
            sort: "speed",
            numeric: true,
            // Room for the rating, the figure and where it runs; the last column to give way.
            rem: 10,
            priority: 13,
            cell: (model) => {
                if (!model.tokensPerSec) return or(null);
                const full = words.tokensPerSec(model.tokensPerSec);
                return known(
                    words.perSecond(Math.round(model.tokensPerSec)),
                    model.speedSource ? `${full} - ${model.speedSource}` : full
                );
            }
        },
        {
            id: "modalities",
            sort: null,
            width: "max-w-[10rem]",
            rem: 9,
            priority: 3,
            cell: (model) => {
                const inputs = list(model.inputs).join(", ");
                const outputs = list(model.outputs).join(", ");
                return inputs || outputs
                    ? known(`${inputs || DASH} -> ${outputs || DASH}`)
                    : or(null);
            }
        },
        {
            id: "license",
            sort: "license",
            width: "max-w-[8rem]",
            rem: 6.5,
            priority: 4,
            cell: (model) => or(model.license || null)
        },
        {
            id: "score",
            sort: "score",
            numeric: true,
            rem: 5,
            priority: 7,
            cell: (model) =>
                model.score === null
                    ? or(null)
                    : known(
                          String(Math.round(model.score)),
                          model.scoreSource
                              ? `${model.score} - ${model.scoreSource}`
                              : String(model.score)
                      )
        }
    ];
}

/** The providers' own marks, side by side, before how many there are. */
function ProviderStack({ names, children }: { names: readonly string[]; children: ReactNode }) {
    const shown = names.slice(0, PROVIDER_MARKS);
    return (
        <span className="inline-flex items-center justify-end gap-1.5">
            {shown.length > 0 ? (
                <span
                    className="flex shrink-0 items-center gap-1"
                    aria-hidden
                    data-provider-marks=""
                >
                    {shown.map((name) => (
                        <IntegrationLogo
                            key={name}
                            slug={marketLogoSlug({ id: "", source: "", maker: name }, name)}
                            name={name}
                            className="size-4"
                        />
                    ))}
                </span>
            ) : null}
            {children}
        </span>
    );
}

function SortHeader({
    column,
    label,
    sort,
    onSort,
    placeOrder
}: {
    /** For the speed column on the list of what can be installed. */
    placeOrder?: PlaceOrderChoice | null;
    column: Column;
    label: string;
    sort: MarketSort | null;
    onSort: (sort: MarketSort | null) => void;
}) {
    const t = useTranslations("modelMarket");
    const by = column.sort;
    const order = placeOrder?.value ?? null;
    const active = placeOrder ? order !== null : by !== null && sort?.by === by;
    const ascending = !placeOrder && sort?.dir === "asc";
    const Icon = !active ? ArrowUpDown : ascending ? ArrowUp : ArrowDown;
    const title = order
        ? t(`order.${order}`, { machine: placeOrder?.machine ?? "" })
        : t("table.sortBy", { column: label });
    return (
        <th
            scope="col"
            aria-sort={active ? (ascending ? "ascending" : "descending") : undefined}
            className={cn(
                "whitespace-nowrap px-3 py-2 font-medium normal-case",
                column.numeric ? "text-end" : "text-start"
            )}
        >
            {by === null ? (
                label
            ) : (
                <button
                    type="button"
                    className={cn(
                        "inline-flex items-center gap-1 rounded hover:text-foreground",
                        active && "text-foreground"
                    )}
                    title={title}
                    onClick={() =>
                        placeOrder
                            ? placeOrder.onChange(nextPlaceOrder(order))
                            : onSort(nextSort(sort, by))
                    }
                >
                    {label}
                    <Icon className={cn("size-3 shrink-0", !active && "opacity-50")} aria-hidden />
                </button>
            )}
        </th>
    );
}

export function ModelTable({
    items,
    sort,
    onSort,
    hasMore,
    loading,
    dimmed,
    onMore,
    onOpen,
    renderActions,
    renderSpeed,
    placeOrder
}: {
    /** On the list of what can be installed, the speed header orders by the machine. */
    placeOrder?: PlaceOrderChoice | null;
    /** Null while the first answer is on the way: the header shows, the rows are skeletons. */
    items: readonly MarketItem[] | null;
    sort: MarketSort | null;
    onSort: (sort: MarketSort | null) => void;
    hasMore: boolean;
    /** A page is on its way. */
    loading: boolean;
    /** The list is being replaced by a new search; the old rows stay, faded. */
    dimmed: boolean;
    onMore: () => void;
    onOpen: (model: MarketItem) => void;
    /** The row's actions, on one line. */
    renderActions: (model: MarketItem) => ReactNode;
    /** The speed cell of a model that runs locally (its estimate on the picked place); null for the published figure. */
    renderSpeed?: (model: MarketItem) => ReactNode | null;
}) {
    const t = useTranslations("modelMarket");
    const locale = useLocale();
    const frame = useRef<HTMLDivElement>(null);
    const width = useWidth(frame);
    const all = marketColumns({
        locale,
        unknown: t("table.unknown"),
        tokensPerSec: (count) => t("card.tokensPerSec", { count: String(count) }),
        perSecond: (count) => t("table.tokensPerSec", { count: String(count) })
    });
    const fitted = visibleColumns<ColumnRoom>(
        [...all, ADDED_COLUMN, ACTIONS_COLUMN],
        width,
        rootRem()
    );
    const shownIds = new Set(fitted.map((column) => column.id));
    const columns = all.filter((column) => shownIds.has(column.id));
    const showAdded = shownIds.has(ADDED_COLUMN.id);
    const span = columns.length + (showAdded ? 2 : 1);
    const label = (id: string) => t(`table.columns.${id}` as MarketKey);
    return (
        <div
            ref={frame}
            className={cn(
                "w-full overflow-x-auto rounded-lg border border-border transition-opacity",
                dimmed && "opacity-60"
            )}
            aria-busy={dimmed || loading || items === null}
            data-market-table=""
        >
            <table className={cn(settingType.body, "w-full")}>
                <caption className="sr-only">{t("table.caption")}</caption>
                <thead className={cn(settingType.small, "bg-surface/60 text-muted-foreground")}>
                    <tr>
                        {columns.map((column) => (
                            <SortHeader
                                key={column.id}
                                column={column}
                                label={label(column.id)}
                                sort={sort}
                                onSort={onSort}
                                placeOrder={column.id === "speed" ? placeOrder : null}
                            />
                        ))}
                        {showAdded ? (
                            <th
                                scope="col"
                                className="whitespace-nowrap px-3 py-2 text-start font-medium normal-case"
                            >
                                {label("added")}
                            </th>
                        ) : null}
                        <th scope="col" className="px-3 py-2">
                            <span className="sr-only">{label("actions")}</span>
                        </th>
                    </tr>
                </thead>
                {items === null ? (
                    <tbody aria-hidden>
                        {Array.from({ length: SKELETON_ROWS }, (_, row) => (
                            <tr key={row} className="border-t border-border">
                                {Array.from({ length: span }, (_, cell) => (
                                    <td key={cell} className="px-3 py-2.5">
                                        <Skeleton
                                            className={cn("h-4", cell === 0 ? "w-40" : "w-12")}
                                        />
                                    </td>
                                ))}
                            </tr>
                        ))}
                    </tbody>
                ) : (
                    <VirtualTableBody
                        items={items}
                        estimate={ROW_ESTIMATE}
                        colSpan={span}
                        getKey={(model) => model.id}
                        onNearEnd={hasMore && !loading ? onMore : undefined}
                        footer={
                            loading && !dimmed ? (
                                <tr className="border-t border-border">
                                    <td colSpan={span} className="px-3 py-2.5">
                                        <span className="sr-only">{t("table.loadingMore")}</span>
                                        <Skeleton className="h-4 w-full" aria-hidden />
                                    </td>
                                </tr>
                            ) : null
                        }
                        renderRow={(model, row) => (
                            <tr
                                key={model.id}
                                {...row}
                                tabIndex={0}
                                aria-label={t("table.open", { name: model.name })}
                                className="cursor-pointer border-t border-border hover:bg-card-hover focus-visible:bg-card-hover focus-visible:outline-none"
                                onClick={() => onOpen(model)}
                                onKeyDown={(event) => {
                                    if (event.target !== event.currentTarget) return;
                                    if (event.key === "Enter" || event.key === " ") {
                                        event.preventDefault();
                                        onOpen(model);
                                    }
                                }}
                            >
                                {columns.map((column) => {
                                    const value = column.cell(model);
                                    const local =
                                        column.id === "speed"
                                            ? (renderSpeed?.(model) ?? null)
                                            : null;
                                    const text = (
                                        <span
                                            className={cn(
                                                "block min-w-0",
                                                column.width && cn("truncate", column.width)
                                            )}
                                            title={value.title}
                                        >
                                            {value.text}
                                        </span>
                                    );
                                    return (
                                        <td
                                            key={column.id}
                                            className={cn(
                                                "px-3 py-2",
                                                !column.width && "whitespace-nowrap",
                                                column.numeric && "text-end tabular-nums",
                                                value.text === DASH &&
                                                    !local &&
                                                    "text-muted-foreground"
                                            )}
                                        >
                                            {column.id === "model" ? (
                                                <span className="flex min-w-0 items-center gap-2 font-medium">
                                                    <MakerLogo model={model} className="size-5" />
                                                    {text}
                                                </span>
                                            ) : column.id === "providers" ? (
                                                <ProviderStack names={model.providerNames ?? []}>
                                                    {text}
                                                </ProviderStack>
                                            ) : local ? (
                                                <span className="inline-flex justify-end">
                                                    {local}
                                                </span>
                                            ) : (
                                                text
                                            )}
                                        </td>
                                    );
                                })}
                                {showAdded ? (
                                    <td
                                        className={cn(
                                            "whitespace-nowrap px-3 py-2",
                                            !model.added && "text-muted-foreground"
                                        )}
                                    >
                                        {model.added ? t("table.added") : DASH}
                                    </td>
                                ) : null}
                                <td
                                    className="whitespace-nowrap px-3 py-2"
                                    onClick={(event) => event.stopPropagation()}
                                    onKeyDown={(event) => event.stopPropagation()}
                                >
                                    <div className="flex flex-nowrap items-center justify-end gap-2">
                                        {renderActions(model)}
                                    </div>
                                </td>
                            </tr>
                        )}
                    />
                )}
            </table>
        </div>
    );
}
