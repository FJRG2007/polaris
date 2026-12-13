"use client";

/**
 * The marketplace as a table: the same models, search and filters as the
 * cards, laid out to compare limits and prices side by side. Every column the
 * database stores is sortable there (`MARKET_SORTS`), so a sort holds across
 * every page rather than only the rows already loaded. A figure no source
 * published is a dash, never a guess. A row opens the model's drawer.
 */

import type { ReactNode } from "react";
import { cn, settingType, Skeleton } from "@polaris/ui";
import type { MarketItem } from "@/lib/marketplace/picks";
import { ArrowDown, ArrowUp, ArrowUpDown } from "lucide-react";
import { useLocale, useTranslations } from "@/components/i18n/i18n-provider";
import { list, price } from "@/components/polar/model-market-card";
import type { MarketSort, MarketSortBy } from "@/lib/marketplace/search";
import { VirtualTableBody } from "@/components/paged-list/virtual-table-body";

type MarketKey = Parameters<ReturnType<typeof useTranslations<"modelMarket">>>[0];

/** A row's height before it is measured. */
const ROW_ESTIMATE = 44;
/** Rows drawn while the first answer is on the way. */
const SKELETON_ROWS = 8;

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

interface Column {
    id: string;
    sort: MarketSortBy | null;
    /** Numbers line up on the end. */
    numeric?: boolean;
    /** A cell of free text: truncated, with the whole of it on hover. */
    width?: string;
    cell: (model: MarketItem) => { text: string; title?: string };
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
            width: "w-[16rem] max-w-[16rem]",
            cell: (model) => known(model.name, `${model.name}\n${model.modelId}`)
        },
        {
            id: "maker",
            sort: "maker",
            width: "w-[10rem] max-w-[10rem]",
            cell: (model) => or(model.maker || null)
        },
        {
            id: "providers",
            sort: null,
            numeric: true,
            cell: (model) => or(model.providers ? String(model.providers) : null)
        },
        {
            id: "context",
            sort: "context",
            numeric: true,
            cell: (model) => tokens(model.contextTokens)
        },
        {
            id: "maxOutput",
            sort: "maxOutput",
            numeric: true,
            cell: (model) => tokens(model.maxOutputTokens)
        },
        {
            id: "maxInput",
            sort: "maxInput",
            numeric: true,
            cell: (model) => tokens(model.maxInputTokens)
        },
        { id: "priceIn", sort: "priceIn", numeric: true, cell: (model) => cost(model.priceIn) },
        {
            id: "priceCachedIn",
            sort: "priceCachedIn",
            numeric: true,
            cell: (model) => cost(model.priceCachedIn)
        },
        { id: "priceOut", sort: "priceOut", numeric: true, cell: (model) => cost(model.priceOut) },
        {
            id: "speed",
            sort: "speed",
            numeric: true,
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
            width: "w-[10rem] max-w-[10rem]",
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
            width: "w-[8rem] max-w-[8rem]",
            cell: (model) => or(model.license || null)
        },
        {
            id: "score",
            sort: "score",
            numeric: true,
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

function SortHeader({
    column,
    label,
    sort,
    onSort
}: {
    column: Column;
    label: string;
    sort: MarketSort | null;
    onSort: (sort: MarketSort | null) => void;
}) {
    const t = useTranslations("modelMarket");
    const by = column.sort;
    const active = by !== null && sort?.by === by;
    const Icon = !active ? ArrowUpDown : sort.dir === "asc" ? ArrowUp : ArrowDown;
    return (
        <th
            scope="col"
            aria-sort={active ? (sort.dir === "asc" ? "ascending" : "descending") : undefined}
            className={cn(
                "whitespace-nowrap px-3 py-2 font-medium",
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
                    title={t("table.sortBy", { column: label })}
                    onClick={() => onSort(nextSort(sort, by))}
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
    renderActions
}: {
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
}) {
    const t = useTranslations("modelMarket");
    const locale = useLocale();
    const columns = marketColumns({
        locale,
        unknown: t("table.unknown"),
        tokensPerSec: (count) => t("card.tokensPerSec", { count: String(count) }),
        perSecond: (count) => t("table.tokensPerSec", { count: String(count) })
    });
    const span = columns.length + 2;
    const label = (id: string) => t(`table.columns.${id}` as MarketKey);
    return (
        <div
            className={cn(
                "overflow-x-auto rounded-lg border border-border transition-opacity",
                dimmed && "opacity-60"
            )}
            aria-busy={dimmed || loading || items === null}
        >
            <table className={cn(settingType.body, "w-full min-w-[80rem]")}>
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
                            />
                        ))}
                        <th
                            scope="col"
                            className="whitespace-nowrap px-3 py-2 text-start font-medium"
                        >
                            {label("added")}
                        </th>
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
                                {columns.map((column, at) => {
                                    const value = column.cell(model);
                                    return (
                                        <td
                                            key={column.id}
                                            className={cn(
                                                "px-3 py-2",
                                                column.width ?? "whitespace-nowrap",
                                                column.numeric && "text-end tabular-nums",
                                                value.text === DASH && "text-muted-foreground",
                                                at === 0 && "font-medium"
                                            )}
                                        >
                                            <span
                                                className={cn(
                                                    "block min-w-0",
                                                    column.width && "truncate"
                                                )}
                                                title={value.title}
                                            >
                                                {value.text}
                                            </span>
                                        </td>
                                    );
                                })}
                                <td
                                    className={cn(
                                        "whitespace-nowrap px-3 py-2",
                                        !model.added && "text-muted-foreground"
                                    )}
                                >
                                    {model.added ? t("table.added") : DASH}
                                </td>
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
