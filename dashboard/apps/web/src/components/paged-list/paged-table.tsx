"use client";

/**
 * A searchable, filterable, sortable table read a page at a time from the
 * server: the directory's own pieces (`usePagedList` and `VirtualTableBody`)
 * with the search box, the cuts, a clickable column header that asks for a new
 * order, and every state between them, so each list that needs them is the
 * same list rather than another copy of it.
 *
 * A search (settled before it is sent) or a change of cut starts the list again
 * from the top, and the next page is asked for as the end comes into view. The
 * first page either arrives with the screen, rendered on the server, or - when
 * the screen did not bring one - is asked for after the first paint, with the
 * rows this tab saw last shown at once while it is. Those rows are kept in
 * memory rather than in storage, because they name people's devices and
 * addresses.
 */

import * as ui from "@polaris/ui";
import { ArrowDown, ArrowUp, Search } from "lucide-react";
import type { ReactNode } from "react";
import { useEffect, useState } from "react";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { VirtualTableBody, type VirtualRowProps } from "@/components/paged-list/virtual-table-body";
import {
    usePagedList,
    type ListPage,
    type LoadPage,
    type PagedList
} from "@/components/paged-list/use-paged-list";

/** How long typing settles before the search asks the server. */
const SEARCH_SETTLE_MS = 300;

/** What a table is narrowed by: the typed search and its cut, or cuts. */
export interface Narrowing<F> {
    readonly query: string;
    readonly filter: F;
}

/** Never equal to a real narrowing, so the first one is always asked for. */
const UNASKED = { query: "\u0000", filter: "\u0000" };

const EMPTY: ListPage<never> = { items: [], next: null };

/** The rows each table showed last, by table, for this tab. */
const shown = new Map<string, ListPage<unknown>>();

export interface PagedTableState<T, F> {
    readonly list: PagedList<T>;
    readonly query: string;
    readonly setQuery: (query: string) => void;
    readonly filter: F;
    readonly setFilter: (filter: F) => void;
    /** Whether a search or a cut is narrowing the rows. */
    readonly narrowed: boolean;
    /** Whether an answer has arrived yet, from this visit or the last one. */
    readonly settled: boolean;
}

export function usePagedTable<T, F>({
    cacheKey,
    load,
    filter: initialFilter,
    first: served
}: {
    cacheKey: string;
    load: LoadPage<T, Narrowing<F>>;
    filter: F;
    /** The first page under no search and `filter`, rendered with the screen.
     *  Pass the prop as it arrives: a new object is read as the server having
     *  drawn the screen again, and the rows on screen are read again with it. */
    first?: ListPage<T>;
}): PagedTableState<T, F> {
    const [query, setQuery] = useState("");
    const [search, setSearch] = useState("");
    const [filter, setFilter] = useState<F>(initialFilter);
    const [cached] = useState(() => (shown.get(cacheKey) as ListPage<T> | undefined) ?? EMPTY);
    const first = served ?? cached;
    const [asked, setAsked] = useState(first !== EMPTY);

    useEffect(() => {
        const timer = setTimeout(() => setSearch(query.trim()), SEARCH_SETTLE_MS);
        return () => clearTimeout(timer);
    }, [query]);

    const list = usePagedList<T, Narrowing<F>>({
        first,
        params: { query: search, filter },
        initialParams: served
            ? { query: "", filter: initialFilter }
            : (UNASKED as unknown as Narrowing<F>),
        load
    });

    useEffect(() => {
        if (!list.loading) return;
        setAsked(true);
    }, [list.loading]);

    const narrowed = search !== "" || JSON.stringify(filter) !== JSON.stringify(initialFilter);
    const resuming = list.items.length === 0 && list.hasMore && !list.error;
    const settled = asked && !list.loading && !resuming;

    // Only the unnarrowed list is kept: it is what the next visit opens on.
    useEffect(() => {
        if (settled && !narrowed && !list.error)
            shown.set(cacheKey, { items: list.items, next: null });
    }, [cacheKey, settled, narrowed, list.error, list.items]);

    return {
        list,
        query,
        setQuery,
        filter,
        setFilter,
        narrowed,
        settled: settled || (first !== EMPTY && !resuming)
    };
}

/** One cut above a table: a labeled choice among fixed values. */
export function PagedTableFilter<V extends string>({
    label,
    value,
    options,
    onChange
}: {
    label: string;
    value: V;
    options: readonly { value: V; label: string }[];
    onChange: (value: V) => void;
}) {
    return (
        <ui.Select
            className="sm:w-44"
            aria-label={label}
            value={value}
            onValueChange={(next) => onChange(next as V)}
            options={options.map((option) => ({ value: option.value, label: option.label }))}
        />
    );
}

/** The search above a table, and the cuts and whatever else the table offers
 *  beside it. Wraps rather than squeezing the search on a narrow screen. */
export function PagedTableToolbar({
    query,
    setQuery,
    searchLabel,
    compact,
    children
}: {
    query: string;
    setQuery: (query: string) => void;
    searchLabel: string;
    /** The search and the rest share one row on a phone too. */
    compact?: boolean;
    children?: ReactNode;
}) {
    return (
        <div
            className={ui.cn(
                "flex min-w-0 gap-2 sm:flex-row sm:flex-wrap sm:items-center",
                compact ? "flex-row items-center" : "flex-col"
            )}
        >
            <div className="relative min-w-0 flex-1 sm:basis-56">
                <Search className="pointer-events-none absolute start-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
                <ui.Input
                    type="search"
                    className="ps-9"
                    placeholder={searchLabel}
                    aria-label={searchLabel}
                    value={query}
                    maxLength={120}
                    onChange={(event) => setQuery(event.target.value)}
                />
            </div>
            {children}
        </div>
    );
}

export interface PagedColumn {
    readonly label: string;
    /** Extra classes for the header cell; a row's cells repeat them. */
    readonly className?: string;
    /** What the header draws instead of the label, for a column that is a
     *  checkbox: the label stays its name to a screen reader. */
    readonly header?: ReactNode;
    /** Makes the header a button that asks for the list sorted by this key. */
    readonly sortKey?: string;
}

/** The order a table is read in, when its columns can be sorted. */
export interface PagedSort {
    readonly key: string;
    readonly direction: "asc" | "desc";
    readonly onSort: (key: string) => void;
}

/** The sentences the table says between rows. */
export interface PagedTableMessages {
    /** A failed read, when the server gave no sentence of its own. */
    readonly failed: string;
    readonly retry: string;
    readonly loadingMore: string;
}

/** The table itself: header, rows drawn as they scroll in, and every state between. */
export function PagedTable<T>({
    state,
    columns,
    estimate,
    getKey,
    renderRow,
    empty,
    noMatch,
    messages,
    sort
}: {
    state: Pick<PagedTableState<T, unknown>, "list" | "narrowed" | "settled">;
    columns: readonly PagedColumn[];
    /** A row's height before it is measured, in pixels. */
    estimate: number;
    getKey: (item: T) => string;
    renderRow: (item: T, row: VirtualRowProps) => ReactNode;
    /** What an empty, unnarrowed list shows. */
    empty: ReactNode;
    noMatch: string;
    /** The table's own wording; the shared one when left out. */
    messages?: PagedTableMessages;
    sort?: PagedSort;
}) {
    const t = useTranslations("components");
    const words = messages ?? {
        failed: t("pagedTable.failed"),
        retry: t("pagedTable.retry"),
        loadingMore: t("pagedTable.loadingMore")
    };
    const { list, narrowed, settled } = state;
    const span = columns.length;
    const failed = (
        <span className="inline-flex flex-wrap items-center justify-center gap-2">
            <span role="alert">{list.error === "failed" ? words.failed : list.error}</span>
            <ui.Button size="sm" variant="ghost" onClick={list.retry}>
                {words.retry}
            </ui.Button>
        </span>
    );

    if (list.items.length === 0 && settled && !list.error && !narrowed) return <>{empty}</>;

    return (
        <div className="min-w-0 overflow-x-auto rounded-lg border border-border">
            <table className={ui.cn(ui.settingType.body, "w-full")}>
                <thead
                    className={ui.cn(
                        ui.settingType.small,
                        "bg-surface/60 text-start text-muted-foreground"
                    )}
                >
                    <tr>
                        {columns.map((column) => (
                            <th
                                key={column.label}
                                scope="col"
                                aria-sort={
                                    column.sortKey && sort?.key === column.sortKey
                                        ? sort.direction === "asc"
                                            ? "ascending"
                                            : "descending"
                                        : undefined
                                }
                                className={ui.cn(
                                    "px-3 py-2 text-start font-medium",
                                    column.className
                                )}
                            >
                                {column.sortKey && sort ? (
                                    <button
                                        type="button"
                                        className="inline-flex items-center gap-1 font-medium hover:text-foreground"
                                        onClick={() => sort.onSort(column.sortKey ?? "")}
                                    >
                                        {column.label}
                                        {sort.key === column.sortKey ? (
                                            sort.direction === "asc" ? (
                                                <ArrowUp
                                                    className="size-3.5 shrink-0"
                                                    aria-hidden
                                                />
                                            ) : (
                                                <ArrowDown
                                                    className="size-3.5 shrink-0"
                                                    aria-hidden
                                                />
                                            )
                                        ) : null}
                                    </button>
                                ) : (
                                    (column.header ?? column.label)
                                )}
                            </th>
                        ))}
                    </tr>
                </thead>
                {list.items.length === 0 ? (
                    <tbody aria-busy={!settled}>
                        {!settled ? (
                            [0, 1, 2].map((row) => (
                                <tr key={row} className="border-t border-border">
                                    <td colSpan={span} className="px-3 py-2">
                                        <ui.Skeleton className="h-6 w-full" />
                                    </td>
                                </tr>
                            ))
                        ) : (
                            <tr>
                                <td
                                    colSpan={span}
                                    className="px-3 py-8 text-center text-muted-foreground"
                                >
                                    {list.error ? failed : noMatch}
                                </td>
                            </tr>
                        )}
                    </tbody>
                ) : (
                    <VirtualTableBody
                        items={list.items}
                        estimate={estimate}
                        colSpan={span}
                        getKey={getKey}
                        onNearEnd={list.loadMore}
                        renderRow={renderRow}
                        footer={
                            list.loading || list.error ? (
                                <tr className="border-t border-border">
                                    <td
                                        colSpan={span}
                                        className={ui.cn(
                                            ui.settingType.hint,
                                            "px-3 py-3 text-center"
                                        )}
                                    >
                                        {list.error ? failed : words.loadingMore}
                                    </td>
                                </tr>
                            ) : null
                        }
                    />
                )}
            </table>
        </div>
    );
}

/** The cells' shared padding, and the one that holds a row's buttons on one line. */
export const CELL = "px-3 py-2 align-middle";
export const ACTIONS_CELL = "w-px whitespace-nowrap px-2 py-1 text-end align-middle";
export const ACTIONS_ROW = "flex flex-nowrap items-center justify-end gap-1";
