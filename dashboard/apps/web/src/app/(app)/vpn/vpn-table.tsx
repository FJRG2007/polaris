"use client";

/**
 * The VPN's tables: the shared paged table (`components/paged-list/paged-table`)
 * with one cut each and the VPN's own wording, read after the first paint
 * instead of with the page.
 */

import type { ReactNode } from "react";
import { useTranslations } from "@/components/i18n/i18n-provider";
import type { VirtualRowProps } from "@/components/paged-list/virtual-table-body";
import {
    PagedTable,
    PagedTableFilter,
    PagedTableToolbar,
    usePagedTable,
    type Narrowing,
    type PagedColumn,
    type PagedTableState
} from "@/components/paged-list/paged-table";
import type { LoadPage } from "@/components/paged-list/use-paged-list";

export { ACTIONS_CELL, ACTIONS_ROW, CELL } from "@/components/paged-list/paged-table";

export type VpnTableState<T, F extends string> = PagedTableState<T, F>;
export type VpnColumn = PagedColumn;

export function useVpnTable<T, F extends string>(options: {
    cacheKey: string;
    load: LoadPage<T, Narrowing<F>>;
    filter: F;
}): VpnTableState<T, F> {
    return usePagedTable<T, F>(options);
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
        <PagedTableToolbar query={state.query} setQuery={state.setQuery} searchLabel={searchLabel}>
            <PagedTableFilter
                label={filterLabel}
                value={state.filter}
                options={filters}
                onChange={state.setFilter}
            />
            {children}
        </PagedTableToolbar>
    );
}

/** The table itself, in the VPN's words. */
export function VpnTable<T>(props: {
    state: Pick<VpnTableState<T, string>, "list" | "narrowed" | "settled">;
    columns: readonly VpnColumn[];
    estimate: number;
    getKey: (item: T) => string;
    renderRow: (item: T, row: VirtualRowProps) => ReactNode;
    empty: ReactNode;
    noMatch: string;
}) {
    const t = useTranslations("vpn");
    return (
        <PagedTable
            {...props}
            messages={{
                failed: t("errors.generic"),
                retry: t("actions.retry"),
                loadingMore: t("table.loadingMore")
            }}
        />
    );
}
