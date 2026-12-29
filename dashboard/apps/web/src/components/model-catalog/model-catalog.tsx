"use client";

/**
 * The model catalog: type tabs, the filter rail, search and sort, and the
 * models as cards or as the table. It holds no data of its own: the screen
 * passes the page the server returned and what each model can do.
 */

import type { ReactNode } from "react";
import type { MarketItem } from "@/lib/marketplace/picks";
import type { MarketSort } from "@/lib/marketplace/search";
import type { MarketFacets } from "@/lib/marketplace/facets";
import { ChevronDown, LayoutGrid, Rows3 } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { ModelCatalogCard } from "@/components/model-catalog/model-catalog-card";
import { CATALOG_SORTS, catalogSortOf, catalogTabs } from "@/lib/marketplace/catalog";
import { FilterBar, FilterRail, type Filters } from "@/components/polar/model-market-filters";
import {
    Button,
    cn,
    DropdownMenu,
    DropdownMenuContent,
    DropdownMenuItem,
    DropdownMenuTrigger,
    settingType,
    Skeleton
} from "@polaris/ui";

export type CatalogView = "cards" | "table";
type Key = Parameters<ReturnType<typeof useTranslations<"modelMarket">>>[0];

const VIEW_KEY = "polaris.catalog.view";
const SKELETON_CARDS = 6;
const GRID = "grid grid-cols-[repeat(auto-fill,minmax(min(100%,18rem),1fr))] gap-3";

/** Cards or table, kept in this browser. */
export function useCatalogView(): [CatalogView, (view: CatalogView) => void] {
    const [view, setView] = useState<CatalogView>("cards");
    useEffect(() => {
        try {
            if (window.localStorage.getItem(VIEW_KEY) === "table") setView("table");
        } catch {
            // Storage blocked: the default stands.
        }
    }, []);
    const keep = useCallback((next: CatalogView) => {
        setView(next);
        try {
            window.localStorage.setItem(VIEW_KEY, next);
        } catch {
            // Storage blocked: the choice lasts while the page is open.
        }
    }, []);
    return [view, keep];
}

/** Asks for the next page as the end of the cards comes into view; the button does the same by hand. */
function More({ loading, onMore }: { loading: boolean; onMore: () => void }) {
    const t = useTranslations("modelMarket");
    const mark = useRef<HTMLDivElement>(null);
    useEffect(() => {
        const node = mark.current;
        if (!node || loading || typeof IntersectionObserver === "undefined") return;
        const observer = new IntersectionObserver(
            (entries) => entries.some((entry) => entry.isIntersecting) && onMore(),
            { rootMargin: "400px" }
        );
        observer.observe(node);
        return () => observer.disconnect();
    }, [loading, onMore]);
    return (
        <div ref={mark} className="flex justify-center">
            <Button size="sm" variant="secondary" onClick={onMore} disabled={loading}>
                {t("catalog.more")}
            </Button>
        </div>
    );
}

export function ModelCatalog({
    filters,
    facets,
    onFilters,
    sort,
    onSort,
    view,
    onView,
    items,
    hasMore,
    loadingMore,
    dimmed,
    empty,
    failed,
    notice,
    table,
    onMore,
    onOpen,
    renderActions,
    renderSpeed
}: {
    filters: Filters;
    facets: MarketFacets | null;
    onFilters: (patch: Partial<Filters>) => void;
    sort: MarketSort | null;
    onSort: (sort: MarketSort | null) => void;
    view: CatalogView;
    onView: (view: CatalogView) => void;
    /** Null while the first answer is on the way. */
    items: readonly MarketItem[] | null;
    hasMore: boolean;
    loadingMore: boolean;
    dimmed: boolean;
    empty: boolean;
    /** Nothing to show because the read failed; `notice` says so. */
    failed: boolean;
    /** Errors and pickers that sit above the list. */
    notice?: ReactNode;
    /** The table layout of the same items. */
    table: ReactNode;
    onMore: () => void;
    onOpen: (model: MarketItem) => void;
    renderActions: (model: MarketItem) => ReactNode;
    renderSpeed: (model: MarketItem) => ReactNode;
}) {
    const t = useTranslations("modelMarket");
    const current = catalogSortOf(sort);
    // A sort only a table header sets is named after its column.
    const sortLabel = current
        ? t(`catalog.${current}`)
        : t(`table.columns.${sort?.by}` as Key);
    return (
        <div className="flex min-w-0 flex-col gap-3">
            <div
                className="flex min-w-0 gap-1 overflow-x-auto"
                role="group"
                aria-label={t("catalog.tabs")}
            >
                {[null, ...catalogTabs(facets)].map((kind) => {
                    const on = kind
                        ? filters.kind.length === 1 && filters.kind[0] === kind
                        : filters.kind.length === 0;
                    return (
                        <Button
                            key={kind ?? "all"}
                            size="sm"
                            variant={on ? "primary" : "ghost"}
                            aria-pressed={on}
                            className="shrink-0"
                            onClick={() => onFilters({ kind: kind ? [kind] : [] })}
                        >
                            {kind ? t(`kind.${kind}`) : t("catalog.all")}
                        </Button>
                    );
                })}
            </div>
            <div className="flex min-w-0 items-start gap-4">
                <FilterRail filters={filters} facets={facets} onChange={onFilters} />
                <div className="flex min-w-0 flex-1 flex-col gap-3">
                    <FilterBar filters={filters} facets={facets} onChange={onFilters} />
                    <div className="flex flex-wrap items-center justify-end gap-2">
                        <DropdownMenu>
                            <DropdownMenuTrigger asChild>
                                <Button size="sm" variant="secondary">
                                    {t("catalog.sort", { by: sortLabel })}
                                    <ChevronDown className="size-3.5 shrink-0 text-muted-foreground" />
                                </Button>
                            </DropdownMenuTrigger>
                            <DropdownMenuContent align="end">
                                {CATALOG_SORTS.map((option) => (
                                    <DropdownMenuItem
                                        key={option.id}
                                        role="menuitemradio"
                                        aria-checked={current === option.id}
                                        onSelect={() => onSort(option.sort)}
                                    >
                                        {t(`catalog.${option.id}`)}
                                    </DropdownMenuItem>
                                ))}
                            </DropdownMenuContent>
                        </DropdownMenu>
                        <div className="flex gap-1" role="group" aria-label={t("catalog.layout")}>
                            {(["cards", "table"] as const).map((option) => (
                                <Button
                                    key={option}
                                    size="sm"
                                    variant={view === option ? "primary" : "secondary"}
                                    aria-pressed={view === option}
                                    aria-label={t(`catalog.${option}`)}
                                    title={t(`catalog.${option}`)}
                                    onClick={() => onView(option)}
                                >
                                    {option === "cards" ? (
                                        <LayoutGrid className="size-4" aria-hidden />
                                    ) : (
                                        <Rows3 className="size-4" aria-hidden />
                                    )}
                                </Button>
                            ))}
                        </div>
                    </div>
                    {notice}
                    {failed ? null : empty ? (
                        <p className={settingType.hint}>{t("empty")}</p>
                    ) : view === "table" ? (
                        table
                    ) : items === null ? (
                        <div className={GRID} aria-busy aria-label={t("table.caption")}>
                            {Array.from({ length: SKELETON_CARDS }, (_, at) => (
                                <Skeleton key={at} className="h-52 w-full" />
                            ))}
                        </div>
                    ) : (
                        <>
                            <ul
                                className={cn(GRID, "transition-opacity", dimmed && "opacity-60")}
                                aria-busy={dimmed}
                                aria-label={t("table.caption")}
                            >
                                {items.map((model) => (
                                    <li
                                        key={model.id}
                                        className="grid min-w-0 [contain-intrinsic-size:auto_16rem] [content-visibility:auto]"
                                    >
                                        <ModelCatalogCard
                                            model={model}
                                            speed={renderSpeed(model)}
                                            actions={renderActions(model)}
                                            onOpen={onOpen}
                                        />
                                    </li>
                                ))}
                            </ul>
                            {hasMore ? <More loading={loadingMore} onMore={onMore} /> : null}
                        </>
                    )}
                </div>
            </div>
        </div>
    );
}
