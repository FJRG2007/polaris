"use client";

/**
 * The model catalog: type tabs, the filter rail, search and sort, and the
 * models as cards or as the table. It holds no data of its own: the screen
 * passes the page the server returned and what each model can do.
 */

import Link from "next/link";
import type { ReactNode } from "react";
import type { MarketItem } from "@/lib/marketplace/picks";
import type { MarketSort } from "@/lib/marketplace/search";
import { PLACE_ORDERS, type PlaceOrder } from "@/lib/marketplace/place-order";
import type { MarketFacets, PlacedFacets } from "@/lib/marketplace/facets";
import { ChevronDown, LayoutGrid, Rows3 } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { AI_PROVIDERS_PAGE } from "@/lib/connections/hub-href";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { ModelCatalogCard } from "@/components/model-catalog/model-catalog-card";
import { CATALOG_SORTS, catalogSortOf, catalogTabs } from "@/lib/marketplace/catalog";
import {
    activeCount,
    FilterBar,
    FilterRail,
    MARKET_PLACES,
    placeFilters,
    placeOf,
    type Filters,
    type MarketPlace,
    type RunsWellOn
} from "@/components/polar/model-market-filters";
import {
    Button,
    cn,
    DropdownMenu,
    DropdownMenuContent,
    DropdownMenuItem,
    DropdownMenuTrigger,
    SegmentedControl,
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

/** Where "add a computer" leads: the download of Polaris Desktop. */
const ADD_COMPUTER_HREF = "/account/downloads";

/** The orders by what a machine can do, as the Sort menu and the table's speed column offer them. */
export interface PlaceOrderChoice {
    /** The order on screen; null under any other one. */
    value: PlaceOrder | null;
    /** The machine picked for estimates, or null when the person has none. */
    machine: string | null;
    /** Why the orders cannot be picked; null when they can. */
    blocked: "no-place" | "unmeasured" | null;
    onChange: (order: PlaceOrder | null) => void;
}

/** The figures of one part of the catalog, or null until they are known. */
function facetsAt(facets: PlacedFacets | null, place: MarketPlace): MarketFacets | null {
    return (place === "all" ? facets : facets?.[place]) ?? null;
}

function PlaceCount({ count }: { count: number | null }) {
    if (count === null) return null;
    return <span className={cn(settingType.hint, "tabular-nums")}>{count.toLocaleString()}</span>;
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

/** Why the list is empty, and what fills it: a provider to connect when none of
 *  the person's serves a model, or the whole catalog when the filters are it. */
function NothingHere({
    filters,
    onFilters
}: {
    filters: Filters;
    onFilters: (patch: Partial<Filters>) => void;
}) {
    const t = useTranslations("modelMarket");
    const ready = placeOf(filters) === "ready";
    const narrowed = activeCount(filters) > 0 || filters.q.trim() !== "";
    return (
        <div className="flex flex-col items-start gap-2 py-6">
            <p className={settingType.body}>{t(ready && !narrowed ? "place.none" : "empty")}</p>
            {ready ? (
                <div className="flex flex-wrap gap-2">
                    {narrowed ? null : (
                        <Button size="sm" asChild>
                            <Link href={AI_PROVIDERS_PAGE}>{t("place.connect")}</Link>
                        </Button>
                    )}
                    <Button
                        size="sm"
                        variant="secondary"
                        onClick={() => onFilters(placeFilters("all"))}
                    >
                        {t("place.seeAll")}
                    </Button>
                </div>
            ) : null}
        </div>
    );
}

export function ModelCatalog({
    filters,
    facets: placed,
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
    renderSpeed,
    placeOrder,
    runsWell = null
}: {
    placeOrder?: PlaceOrderChoice;
    /** Offered on the list of what can be installed, on a measured machine. */
    runsWell?: RunsWellOn | null;
    filters: Filters;
    facets: PlacedFacets | null;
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
    const facets = facetsAt(placed, placeOf(filters));
    // A sort only a table header sets is named after its column.
    const orderName = (order: PlaceOrder) =>
        placeOrder?.machine
            ? t(`order.${order}`, { machine: placeOrder.machine })
            : t(`order.${order}Any`);
    const sortLabel = placeOrder?.value
        ? orderName(placeOrder.value)
        : current
          ? t(`catalog.${current}`)
          : t(`table.columns.${sort?.by}` as Key);
    return (
        <div className="flex min-w-0 flex-col gap-3">
            <div className="flex min-w-0 items-start gap-4">
                <FilterRail
                    filters={filters}
                    facets={facets}
                    onChange={onFilters}
                    runsWell={runsWell}
                />
                <div className="flex min-w-0 flex-1 flex-col gap-3">
                    {/* The strip above it covers the page's own padding, where the
                        list would otherwise show over the search as it scrolls. */}
                    <div className="sticky top-0 z-10 flex min-w-0 flex-col gap-2 bg-background py-2 before:absolute before:inset-x-0 before:-top-6 before:h-6 before:bg-background">
                        <SegmentedControl
                            aria-label={t("place.title")}
                            className="self-start"
                            value={placeOf(filters)}
                            onValueChange={(place) => onFilters(placeFilters(place))}
                            options={MARKET_PLACES.map((place) => ({
                                value: place,
                                title: t(`place.hint.${place}`),
                                label: (
                                    <span className="flex items-center gap-1.5">
                                        {t(`place.${place}`)}
                                        <PlaceCount
                                            count={facetsAt(placed, place)?.total ?? null}
                                        />
                                    </span>
                                )
                            }))}
                        />
                        <FilterBar
                            filters={filters}
                            facets={facets}
                            onChange={onFilters}
                            runsWell={runsWell}
                        >
                            <DropdownMenu>
                                <DropdownMenuTrigger asChild>
                                    <Button size="sm" variant="secondary">
                                        {t("catalog.sort", { by: sortLabel })}
                                        <ChevronDown className="size-3.5 shrink-0 text-muted-foreground" />
                                    </Button>
                                </DropdownMenuTrigger>
                                <DropdownMenuContent align="end" className="max-w-[18rem]">
                                    {(placeOrder ? PLACE_ORDERS : []).map((order) => (
                                        <DropdownMenuItem
                                            key={order}
                                            role="menuitemradio"
                                            aria-checked={placeOrder?.value === order}
                                            disabled={placeOrder?.blocked !== null}
                                            onSelect={() => placeOrder?.onChange(order)}
                                        >
                                            <span className="min-w-0 break-words">
                                                {orderName(order)}
                                            </span>
                                        </DropdownMenuItem>
                                    ))}
                                    {placeOrder?.blocked ? (
                                        <>
                                            <p className={cn(settingType.hint, "px-2 py-1")}>
                                                {placeOrder.blocked === "unmeasured"
                                                    ? t("order.unmeasured", {
                                                          machine: placeOrder.machine ?? ""
                                                      })
                                                    : t("order.noPlace")}
                                            </p>
                                            {placeOrder.blocked === "no-place" ? (
                                                <DropdownMenuItem asChild>
                                                    <Link href={ADD_COMPUTER_HREF}>
                                                        {t("order.add")}
                                                    </Link>
                                                </DropdownMenuItem>
                                            ) : null}
                                        </>
                                    ) : null}
                                    {CATALOG_SORTS.map((option) => (
                                        <DropdownMenuItem
                                            key={option.id}
                                            role="menuitemradio"
                                            aria-checked={!placeOrder?.value && current === option.id}
                                            onSelect={() => onSort(option.sort)}
                                        >
                                            {t(`catalog.${option.id}`)}
                                        </DropdownMenuItem>
                                    ))}
                                </DropdownMenuContent>
                            </DropdownMenu>
                            <div
                                className="flex gap-1"
                                role="group"
                                aria-label={t("catalog.layout")}
                            >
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
                        </FilterBar>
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
                    </div>
                    {notice}
                    {failed ? null : empty ? (
                        <NothingHere filters={filters} onFilters={onFilters} />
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
                                            speedFirst={Boolean(placeOrder?.value)}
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
