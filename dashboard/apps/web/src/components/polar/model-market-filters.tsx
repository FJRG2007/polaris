"use client";

/**
 * The marketplace's filter bar: a search field, then one compact menu per
 * filter - several choices for type, host, speed and license, one band for
 * price and context - and the two flags. What is set shows as a removable chip
 * under the bar, with one button to clear them all. On a phone the menus move
 * into a sheet, so the list keeps the screen.
 */

import { useDisplayFormat } from "@/components/display-format";
import { useState, type ReactNode } from "react";
import { IntegrationLogo } from "@/components/logos";
import { marketLogoSlug } from "@/components/polar/model-market-card";
import { useWide } from "@/components/polar/use-wide";
import type { MarketFacets } from "@/lib/marketplace/facets";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { Check, ChevronDown, SlidersHorizontal, X } from "lucide-react";
import {
    MARKET_CAPABILITIES,
    MARKET_HOSTS,
    MARKET_KINDS,
    MARKET_SIZES,
    MARKET_SPEEDS,
    type MARKET_RUNS_ON,
    type MarketCapability,
    type MarketSize
} from "@/lib/marketplace/search";
import {
    CONTEXT_STEPS,
    PRICE_STEPS,
    shortPrice,
    shortTokens
} from "@/lib/marketplace/filter-presets";
import {
    Badge,
    Button,
    Checkbox,
    cn,
    Dialog,
    DialogDescription,
    DialogTitle,
    DropdownMenu,
    DropdownMenuContent,
    DropdownMenuItem,
    DropdownMenuTrigger,
    Input,
    SheetContent,
    Skeleton,
    settingType
} from "@polaris/ui";

const SIZE_NAMES = Object.keys(MARKET_SIZES) as MarketSize[];

export type Filters = {
    q: string;
    kind: (typeof MARKET_KINDS)[number][];
    host: (typeof MARKET_HOSTS)[number][];
    runsOn: (typeof MARKET_RUNS_ON)[number][];
    size: MarketSize[];
    /** Only what runs well on the machine picked for estimates. */
    runsWell: boolean;
    speed: (typeof MARKET_SPEEDS)[number][];
    license: string[];
    capability: MarketCapability[];
    maker: string[];
    free: boolean;
    maxPriceIn: number | null;
    minContext: number | null;
    openWeights: boolean;
    uncensored: boolean;
    /** Only what this person's own providers already serve. */
    ready: boolean;
};

export const EMPTY_FILTERS: Filters = {
    q: "",
    kind: [],
    host: [],
    runsOn: [],
    size: [],
    runsWell: false,
    speed: [],
    license: [],
    capability: [],
    maker: [],
    free: false,
    maxPriceIn: null,
    minContext: null,
    openWeights: false,
    uncensored: false,
    ready: false
};

/** Which part of the catalog is on screen: all of it, what the person can use
 *  now, or what they can download and run. */
export const MARKET_PLACES = ["ready", "all", "install"] as const;
export type MarketPlace = (typeof MARKET_PLACES)[number];

export function placeOf(filters: Pick<Filters, "ready" | "runsOn">): MarketPlace {
    if (filters.ready) return "ready";
    return filters.runsOn.some((value) => value !== "cloud") ? "install" : "all";
}

/** The filters that show a part of the catalog. The provider picked goes: each
 *  part lists its own. */
export function placeFilters(
    place: MarketPlace
): Pick<Filters, "ready" | "runsOn" | "maker" | "runsWell"> {
    return {
        runsWell: false,
        ready: place === "ready",
        runsOn: place === "install" ? ["computer", "server"] : [],
        maker: []
    };
}

/** Where a model runs, when an old link set it to something the switch between
 *  parts does not show ("cloud"). */
function strayRunsOn(filters: Filters): Filters["runsOn"] {
    return placeOf(filters) === "install" ? [] : filters.runsOn;
}

/** Every filter off, in the same part of the catalog and with the same words typed. */
function cleared(filters: Filters): Filters {
    return {
        ...EMPTY_FILTERS,
        q: filters.q,
        ready: filters.ready,
        runsOn: placeOf(filters) === "install" ? filters.runsOn : []
    };
}

/** How many filters besides the search are set. */
export function activeCount(filters: Filters): number {
    return (
        filters.kind.length +
        filters.host.length +
        strayRunsOn(filters).length +
        filters.size.length +
        (filters.runsWell ? 1 : 0) +
        filters.speed.length +
        filters.license.length +
        filters.capability.length +
        filters.maker.length +
        (filters.free ? 1 : 0) +
        (filters.maxPriceIn === null ? 0 : 1) +
        (filters.minContext === null ? 0 : 1) +
        (filters.openWeights ? 1 : 0) +
        (filters.uncensored ? 1 : 0)
    );
}

interface MenuOption {
    value: string;
    label: string;
    count?: number;
}

/** One filter as a menu: ticks for several values, or one band picked again to clear it. */
function FilterMenu({
    label,
    options,
    values,
    onChange,
    multiple,
    className
}: {
    label: string;
    options: readonly MenuOption[];
    values: readonly string[];
    onChange: (next: string[]) => void;
    multiple: boolean;
    className?: string;
}) {
    const display = useDisplayFormat();
    return (
        <DropdownMenu>
            <DropdownMenuTrigger asChild>
                <Button
                    variant="secondary"
                    size="sm"
                    className={cn("justify-between", className)}
                    aria-label={label}
                >
                    <span className="min-w-0 truncate">{label}</span>
                    {values.length > 0 ? <Badge className="shrink-0">{values.length}</Badge> : null}
                    <ChevronDown className="size-3.5 shrink-0 text-muted-foreground" />
                </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent
                align="start"
                className="max-h-[min(20rem,var(--radix-dropdown-menu-content-available-height))] min-w-48"
            >
                {options.map((option) => {
                    const on = values.includes(option.value);
                    return (
                        <DropdownMenuItem
                            key={option.value}
                            role={multiple ? "menuitemcheckbox" : "menuitemradio"}
                            aria-checked={on}
                            className="pe-8"
                            onSelect={(event) => {
                                if (multiple) event.preventDefault();
                                if (!multiple) return onChange(on ? [] : [option.value]);
                                onChange(
                                    on
                                        ? values.filter((value) => value !== option.value)
                                        : [...values, option.value]
                                );
                            }}
                        >
                            <span className="min-w-0 flex-1 truncate" title={option.label}>
                                {option.label}
                            </span>
                            {option.count !== undefined ? (
                                <span className={cn(settingType.hint, "shrink-0 tabular-nums")}>
                                    {display.number(option.count)}
                                </span>
                            ) : null}
                            {on ? <Check className="absolute end-2 text-primary" /> : null}
                        </DropdownMenuItem>
                    );
                })}
            </DropdownMenuContent>
        </DropdownMenu>
    );
}

function Flag({
    label,
    on,
    onChange,
    className
}: {
    label: string;
    on: boolean;
    onChange: (next: boolean) => void;
    className?: string;
}) {
    return (
        <Button
            size="sm"
            variant={on ? "primary" : "secondary"}
            aria-pressed={on}
            className={className}
            onClick={() => onChange(!on)}
        >
            <span className="min-w-0 truncate" title={label}>
                {label}
            </span>
        </Button>
    );
}

/** Rows a list shows before "Show all". */
const LISTED = 8;

/** One titled group of ticks with the catalog's count of each; skeletons until the counts arrive. */
function CheckList({
    title,
    options,
    values,
    onChange,
    logos = false
}: {
    title: string;
    options: { value: string; label: string; count: number }[] | null;
    values: readonly string[];
    onChange: (values: string[]) => void;
    logos?: boolean;
}) {
    const display = useDisplayFormat();
    const t = useTranslations("modelMarket");
    const [all, setAll] = useState(false);
    if (options && options.length === 0) return null;
    // A ticked one is never hidden behind "Show all".
    const shown = options?.filter(
        (option, at) => all || at < LISTED || values.includes(option.value)
    );
    return (
        <fieldset className="flex min-w-0 flex-col gap-1">
            <legend className={cn(settingType.small, "mb-1 text-muted-foreground")}>{title}</legend>
            {shown ? (
                shown.map((option) => (
                    <label
                        key={option.value}
                        className={cn(settingType.body, "flex min-w-0 cursor-pointer items-center gap-2")}
                    >
                        <Checkbox
                            checked={values.includes(option.value)}
                            onChange={(event) =>
                                onChange(
                                    event.target.checked
                                        ? [...values, option.value]
                                        : values.filter((value) => value !== option.value)
                                )
                            }
                        />
                        {logos ? (
                            <IntegrationLogo
                                slug={marketLogoSlug(
                                    { id: "", source: "", maker: option.label },
                                    option.label
                                )}
                                name={option.label}
                                className="size-4 shrink-0"
                            />
                        ) : null}
                        <span className="min-w-0 flex-1 truncate" title={option.label}>
                            {option.label}
                        </span>
                        <span className={cn(settingType.hint, "shrink-0 tabular-nums")}>
                            {display.number(option.count)}
                        </span>
                    </label>
                ))
            ) : (
                <>
                    <Skeleton className="h-4 w-full" />
                    <Skeleton className="h-4 w-3/4" />
                    <Skeleton className="h-4 w-5/6" />
                </>
            )}
            {options && options.length > LISTED ? (
                <Button size="xs" variant="ghost" className="w-fit" onClick={() => setAll(!all)}>
                    {t(all ? "filter.less" : "filter.more")}
                </Button>
            ) : null}
        </fieldset>
    );
}

/** The machine "Runs well on" is about, and how many of the matches run well there. */
export interface RunsWellOn {
    machine: string;
    count: number | null;
}

/** The menus and flags, in the bar and in the phone sheet alike. */
function Controls({
    filters,
    facets,
    onChange,
    stacked,
    runsWell
}: {
    runsWell?: RunsWellOn | null;
    filters: Filters;
    facets: MarketFacets | null;
    onChange: (patch: Partial<Filters>) => void;
    stacked: boolean;
}) {
    const display = useDisplayFormat();
    const t = useTranslations("modelMarket");
    const cls = stacked ? "w-full" : undefined;
    const hosts = MARKET_HOSTS.map((value) => ({
        value,
        label: t(`host.${value}`),
        count: facets?.hosts[value]
    }));
    const place = placeOf(filters);
    const sizes = SIZE_NAMES.map((value) => ({ value, label: t(`size.${value}`) }));
    const speeds = MARKET_SPEEDS.map((value) => ({ value, label: t(`speed.${value}`) }));
    const prices = PRICE_STEPS.filter((value) => value > 0).map((value) => ({
        value: String(value),
        label: t("filter.priceUpTo", { price: shortPrice(value) })
    }));
    const contexts = CONTEXT_STEPS.map((value) => ({
        value: String(value),
        label: t("filter.contextAtLeast", { size: shortTokens(value) })
    }));
    const licenses = (facets?.licenses ?? []).map((entry) => ({
        value: entry.name,
        label: entry.name,
        count: entry.count
    }));
    return (
        <>
            {facets?.free ? (
                <Flag
                    label={`${t("filter.free")} (${display.number(facets.free)})`}
                    on={filters.free}
                    onChange={(free) => onChange({ free })}
                    className={cls}
                />
            ) : null}
            <CheckList
                title={t("filter.capabilities")}
                options={
                    facets &&
                    MARKET_CAPABILITIES.filter((value) => facets.capabilities?.[value]).map(
                        (value) => ({
                            value,
                            label: t(`capability.${value}`),
                            count: facets.capabilities[value]
                        })
                    )
                }
                values={filters.capability}
                onChange={(capability) =>
                    onChange({ capability: capability as Filters["capability"] })
                }
            />
            {place === "install" ? null : (
                <CheckList
                    title={t("filter.provider")}
                    options={
                        facets &&
                        (facets.makers ?? []).map((entry) => ({
                            value: entry.name,
                            label: entry.name,
                            count: entry.count
                        }))
                    }
                    values={filters.maker}
                    onChange={(maker) => onChange({ maker })}
                    logos
                />
            )}
            {place === "ready" ? null : (
                <FilterMenu
                    multiple
                    label={t("filter.size")}
                    options={sizes}
                    values={filters.size}
                    onChange={(size) => onChange({ size: size as Filters["size"] })}
                    className={cls}
                />
            )}
            {runsWell ? (
                <Flag
                    label={`${t("filter.runsWell", { machine: runsWell.machine })}${
                        runsWell.count === null ? "" : ` (${display.number(runsWell.count)})`
                    }`}
                    on={filters.runsWell}
                    onChange={(next) => onChange({ runsWell: next })}
                    className={cls}
                />
            ) : null}
            {place === "all" ? (
                <FilterMenu
                    multiple
                    label={t("filter.host")}
                    options={hosts}
                    values={filters.host}
                    onChange={(host) => onChange({ host: host as Filters["host"] })}
                    className={cls}
                />
            ) : null}
            {place === "install" ? null : (
                <FilterMenu
                    multiple={false}
                    label={t("filter.price")}
                    options={prices}
                    values={filters.maxPriceIn === null ? [] : [String(filters.maxPriceIn)]}
                    onChange={([value]) =>
                        onChange({ maxPriceIn: value === undefined ? null : Number(value) })
                    }
                    className={cls}
                />
            )}
            <FilterMenu
                multiple={false}
                label={t("filter.context")}
                options={contexts}
                values={filters.minContext === null ? [] : [String(filters.minContext)]}
                onChange={([value]) =>
                    onChange({ minContext: value === undefined ? null : Number(value) })
                }
                className={cls}
            />
            <FilterMenu
                multiple
                label={t("filter.speed")}
                options={speeds}
                values={filters.speed}
                onChange={(speed) => onChange({ speed: speed as Filters["speed"] })}
                className={cls}
            />
            {licenses.length > 0 ? (
                <FilterMenu
                    multiple
                    label={t("filter.license")}
                    options={licenses}
                    values={filters.license}
                    onChange={(license) => onChange({ license })}
                    className={cls}
                />
            ) : null}
            <Flag
                label={t("filter.openWeights")}
                on={filters.openWeights}
                onChange={(openWeights) => onChange({ openWeights })}
                className={cls}
            />
            <Flag
                label={t("filter.uncensored")}
                on={filters.uncensored}
                onChange={(uncensored) => onChange({ uncensored })}
                className={cls}
            />
        </>
    );
}

/** What is set, one removable chip each. */
function ActiveChips({
    filters,
    onChange
}: {
    filters: Filters;
    onChange: (patch: Partial<Filters>) => void;
}) {
    const t = useTranslations("modelMarket");
    const chips: { key: string; label: string; remove: () => void }[] = [
        ...filters.kind.map((value) => ({
            key: `kind:${value}`,
            label: `${t("filter.kind")}: ${t(`kind.${value}`)}`,
            remove: () => onChange({ kind: filters.kind.filter((one) => one !== value) })
        })),
        ...filters.host.map((value) => ({
            key: `host:${value}`,
            label: `${t("filter.host")}: ${t(`host.${value}`)}`,
            remove: () => onChange({ host: filters.host.filter((one) => one !== value) })
        })),
        // Which part of the catalog shows is the switch above, not a chip; only
        // an old link's "cloud" has no place there.
        ...strayRunsOn(filters).map((value) => ({
            key: `runsOn:${value}`,
            label: `${t("filter.runsOn")}: ${t(`runsOn.${value}`)}`,
            remove: () => onChange({ runsOn: filters.runsOn.filter((one) => one !== value) })
        })),
        ...(filters.runsWell
            ? [
                  {
                      key: "runsWell",
                      label: t("filter.runsWellChip"),
                      remove: () => onChange({ runsWell: false })
                  }
              ]
            : []),
        ...filters.size.map((value) => ({
            key: `size:${value}`,
            label: `${t("filter.size")}: ${t(`size.${value}`)}`,
            remove: () => onChange({ size: filters.size.filter((one) => one !== value) })
        })),
        ...filters.speed.map((value) => ({
            key: `speed:${value}`,
            label: `${t("filter.speed")}: ${t(`speed.${value}`)}`,
            remove: () => onChange({ speed: filters.speed.filter((one) => one !== value) })
        })),
        ...filters.license.map((value) => ({
            key: `license:${value}`,
            label: `${t("filter.license")}: ${value}`,
            remove: () => onChange({ license: filters.license.filter((one) => one !== value) })
        }))
    ];
    chips.push(
        ...filters.capability.map((value) => ({
            key: `capability:${value}`,
            label: t(`capability.${value}`),
            remove: () =>
                onChange({ capability: filters.capability.filter((one) => one !== value) })
        })),
        ...filters.maker.map((value) => ({
            key: `maker:${value}`,
            label: `${t("filter.provider")}: ${value}`,
            remove: () => onChange({ maker: filters.maker.filter((one) => one !== value) })
        }))
    );
    if (filters.free)
        chips.push({
            key: "free",
            label: t("filter.free"),
            remove: () => onChange({ free: false })
        });
    if (filters.maxPriceIn !== null) {
        const price =
            filters.maxPriceIn === 0
                ? t("filter.priceFree")
                : t("filter.priceUpTo", { price: shortPrice(filters.maxPriceIn) });
        chips.push({
            key: "price",
            label: `${t("filter.price")}: ${price}`,
            remove: () => onChange({ maxPriceIn: null })
        });
    }
    if (filters.minContext !== null)
        chips.push({
            key: "context",
            label: `${t("filter.context")}: ${t("filter.contextAtLeast", { size: shortTokens(filters.minContext) })}`,
            remove: () => onChange({ minContext: null })
        });
    if (filters.openWeights)
        chips.push({
            key: "open",
            label: t("filter.openWeights"),
            remove: () => onChange({ openWeights: false })
        });
    if (filters.uncensored)
        chips.push({
            key: "uncensored",
            label: t("filter.uncensored"),
            remove: () => onChange({ uncensored: false })
        });
    if (chips.length === 0) return null;
    return (
        <div
            className="flex flex-wrap items-center gap-2"
            role="group"
            aria-label={t("filter.active")}
        >
            {chips.map((chip) => (
                <Badge key={chip.key} className="max-w-full gap-1">
                    <span className="min-w-0 truncate" title={chip.label}>
                        {chip.label}
                    </span>
                    <button
                        type="button"
                        className="shrink-0"
                        aria-label={t("filter.remove", { name: chip.label })}
                        onClick={chip.remove}
                    >
                        <X className="size-3" />
                    </button>
                </Badge>
            ))}
            <Button size="xs" variant="ghost" onClick={() => onChange(cleared(filters))}>
                {t("filter.clear")}
            </Button>
        </div>
    );
}

export function FilterBar({
    filters,
    facets,
    onChange,
    children,
    runsWell
}: {
    runsWell?: RunsWellOn | null;
    filters: Filters;
    facets: MarketFacets | null;
    onChange: (patch: Partial<Filters>) => void;
    /** Sort and layout, on the search's own line. */
    children?: ReactNode;
}) {
    const t = useTranslations("modelMarket");
    const wide = useWide();
    const [sheet, setSheet] = useState(false);
    const count = activeCount(filters);
    return (
        <div className="space-y-2">
            <div className="flex flex-wrap items-center gap-2">
                <Input
                    className="min-w-0 flex-[1_1_14rem]"
                    value={filters.q}
                    onChange={(event) => onChange({ q: event.target.value })}
                    placeholder={t("search")}
                    aria-label={t("search")}
                    maxLength={100}
                />
                {wide ? null : (
                    <Button size="sm" variant="secondary" onClick={() => setSheet(true)}>
                        <SlidersHorizontal className="size-4" />
                        {t("filter.title")}
                        {count > 0 ? <Badge>{count}</Badge> : null}
                    </Button>
                )}
                {children}
            </div>
            <ActiveChips filters={filters} onChange={onChange} />
            {wide ? null : (
                <Dialog open={sheet} onOpenChange={setSheet}>
                    <SheetContent className="sm:w-[24rem]">
                        <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto overscroll-contain p-4">
                            <DialogTitle>{t("filter.title")}</DialogTitle>
                            <DialogDescription className="sr-only">
                                {t("filter.sheetHint")}
                            </DialogDescription>
                            <Controls
                                filters={filters}
                                facets={facets}
                                onChange={onChange}
                                stacked
                                runsWell={runsWell}
                            />
                        </div>
                        <div className="flex shrink-0 gap-2 border-t border-border p-3">
                            <Button
                                variant="secondary"
                                className="flex-1"
                                disabled={count === 0}
                                onClick={() => onChange(cleared(filters))}
                            >
                                {t("filter.clear")}
                            </Button>
                            <Button className="flex-1" onClick={() => setSheet(false)}>
                                {t("filter.show")}
                            </Button>
                        </div>
                    </SheetContent>
                </Dialog>
            )}
        </div>
    );
}

/** The filters beside the list on a wide screen; on a phone they are in `FilterBar`'s sheet. */
export function FilterRail({
    filters,
    facets,
    onChange,
    runsWell
}: {
    runsWell?: RunsWellOn | null;
    filters: Filters;
    facets: MarketFacets | null;
    onChange: (patch: Partial<Filters>) => void;
}) {
    const t = useTranslations("modelMarket");
    if (!useWide()) return null;
    return (
        // Stays put while the list scrolls, and scrolls by itself when it is
        // taller than the page.
        <aside
            className="sticky top-0 flex max-h-[calc(100dvh-var(--header-height,4rem)-var(--notice-height,0px))] w-56 shrink-0 flex-col gap-3 overflow-y-auto overscroll-contain pb-6 pe-2 pt-2 [&>*]:shrink-0"
            aria-label={t("filter.title")}
        >
            <Controls
                filters={filters}
                facets={facets}
                onChange={onChange}
                runsWell={runsWell}
                stacked
            />
        </aside>
    );
}
