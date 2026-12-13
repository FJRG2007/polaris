"use client";

/**
 * The VPN's tables: the directory's own pieces (`usePagedList` and
 * `VirtualTableBody`), read after the first paint instead of with the page.
 *
 * Each table is asked for a page at a time, narrowed by the database: a search
 * (settled before it is sent) or a cut starts it again from the top, and the
 * next page is asked for as the end comes into view. The rows this tab saw last
 * are shown at once while the first page is asked again, kept in memory rather
 * than in storage because they name people's machines and addresses.
 */

import * as ui from "@polaris/ui";
import { Search } from "lucide-react";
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

interface Narrowing<F extends string> {
    readonly query: string;
    readonly filter: F;
}

/** Never equal to a real narrowing, so the first one is always asked for. */
const UNASKED = { query: "\u0000", filter: "\u0000" };

const EMPTY: ListPage<never> = { items: [], next: null };

/** The rows each table showed last, by table, for this tab. */
const shown = new Map<string, ListPage<unknown>>();

export interface VpnTableState<T, F extends string> {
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

export function useVpnTable<T, F extends string>({
    cacheKey,
    load,
    filter: initialFilter
}: {
    cacheKey: string;
    load: LoadPage<T, Narrowing<F>>;
    filter: F;
}): VpnTableState<T, F> {
    const [query, setQuery] = useState("");
    const [search, setSearch] = useState("");
    const [filter, setFilter] = useState<F>(initialFilter);
    const [first] = useState(() => (shown.get(cacheKey) as ListPage<T> | undefined) ?? EMPTY);
    const [asked, setAsked] = useState(first !== EMPTY);

    useEffect(() => {
        const timer = setTimeout(() => setSearch(query.trim()), SEARCH_SETTLE_MS);
        return () => clearTimeout(timer);
    }, [query]);

    const list = usePagedList<T, Narrowing<F>>({
        first,
        params: { query: search, filter },
        initialParams: UNASKED as Narrowing<F>,
        load
    });

    useEffect(() => {
        if (!list.loading) return;
        setAsked(true);
    }, [list.loading]);

    const narrowed = search !== "" || filter !== initialFilter;
    const settled = asked && !list.loading;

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
        settled: settled || first !== EMPTY
    };
}

/** The search and the cut above a table, and whatever the table offers beside them. */
export function VpnTableToolbar<F extends string>({
    state,
    filters,
    filterLabel,
    searchLabel,
    children
}: {
    state: Pick<VpnTableState<unknown, F>, "query" | "setQuery" | "filter" | "setFilter">;
    filters: readonly { value: F; label: string }[];
    filterLabel: string;
    searchLabel: string;
    children?: ReactNode;
}) {
    return (
        <div className="flex min-w-0 flex-col gap-2 sm:flex-row sm:items-center">
            <div className="relative min-w-0 flex-1">
                <Search className="pointer-events-none absolute start-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
                <ui.Input
                    type="search"
                    className="ps-9"
                    placeholder={searchLabel}
                    aria-label={searchLabel}
                    value={state.query}
                    onChange={(event) => state.setQuery(event.target.value)}
                />
            </div>
            <ui.Select
                className="sm:w-44"
                aria-label={filterLabel}
                value={state.filter}
                onValueChange={(value) => state.setFilter(value as F)}
                options={filters.map(({ value, label }) => ({ value, label }))}
            />
            {children}
        </div>
    );
}

export interface VpnColumn {
    readonly label: string;
    /** Extra classes for the header cell; a row's cells repeat them. */
    readonly className?: string;
}

/** The table itself: header, rows drawn as they scroll in, and every state between. */
export function VpnTable<T>({
    state,
    columns,
    estimate,
    getKey,
    renderRow,
    empty,
    noMatch
}: {
    state: Pick<VpnTableState<T, string>, "list" | "narrowed" | "settled">;
    columns: readonly VpnColumn[];
    /** A row's height before it is measured, in pixels. */
    estimate: number;
    getKey: (item: T) => string;
    renderRow: (item: T, row: VirtualRowProps) => ReactNode;
    /** What an empty, unnarrowed list shows. */
    empty: ReactNode;
    noMatch: string;
}) {
    const t = useTranslations("vpn");
    const { list, narrowed, settled } = state;
    const span = columns.length;
    const failed = (
        <span className="inline-flex flex-wrap items-center justify-center gap-2">
            <span role="alert">{list.error === "failed" ? t("errors.generic") : list.error}</span>
            <ui.Button size="sm" variant="ghost" onClick={list.retry}>
                {t("actions.retry")}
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
                                className={ui.cn(
                                    "px-3 py-2 text-start font-medium",
                                    column.className
                                )}
                            >
                                {column.label}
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
                                        {list.error ? failed : t("table.loadingMore")}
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
