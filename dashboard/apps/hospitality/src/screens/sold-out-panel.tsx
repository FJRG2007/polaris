"use client";

/**
 * "86" from the kitchen or the bar: the station marks a dish sold out the
 * moment it runs out, and back in stock when it has it again, without a
 * manager and without leaving its screen. What is sold out now is listed
 * first, each with its one-tap "Back in stock"; the rest of the menu is found
 * by name or category. Every till, handheld and the guest menu take the change
 * at once through the live channel; the server refuses the dish from then on.
 *
 * Toast and Square both 86 this way, from the POS or the kitchen display, and
 * keep an item out until somebody brings it back - nothing comes back on its
 * own. Optimistic: the row flips at once and flips back with the reason if the
 * server refuses.
 *
 * Extras run out too (no more bacon, the last of the gluten-free bread): the
 * Extras tab marks an option out the same way, for the whole venue, and every
 * till stops offering it at once (model/sold-out-options).
 */

import { TOUCH, TOUCH_ROW } from "./touch";
import { CategoryIcon } from "./category-icon";
import { useHospitalityLive } from "./live-client";
import { TILE_TINT, categoryColor } from "./swatch";
import { searchProducts } from "../model/product-search";
import { flipOption, menuOptions, searchOptions, soldOutOptions, type MenuOption } from "../model/sold-out-options";
import { Ban, Check, PackageX, Search } from "lucide-react";
import type { MenuView, ProductView } from "../lib/catalog";
import { useCallback, useEffect, useMemo, useState } from "react";
import { readCache, unwrap, useHospitalityT, writeCache } from "./i18n";
import { readMenuAction, setAvailabilityAction, setOptionSoldOutAction } from "../actions/catalog";
import { Button, Dialog, DialogContent, DialogHeader, DialogTitle, Input, SegmentedControl, cn, useToast } from "@polaris/ui";

/** Rows drawn at a time; "Show more" draws the next ones. */
export const SOLD_OUT_PAGE = 40;

/** The sold-out button of a station screen: the count of dishes out now, and the panel it opens. */
export function SoldOutButton({ venueId }: { venueId: string | null }) {
    const t = useHospitalityT();
    const [open, setOpen] = useState(false);
    const [menu, setMenu] = useState<MenuView | null>(() => readCache<MenuView>("menu"));
    const load = useCallback(() => {
        unwrap(() => readMenuAction({ venueId }), t("errors.loadFailed"))
            .then((answer) => {
                setMenu(answer.menu);
                writeCache("menu", answer.menu);
            })
            .catch(() => undefined);
    }, [venueId, t]);
    useEffect(load, [load]);
    // Dishes and extras out now: the badge counts both, so a station sees at a glance something is missing.
    const out = menu
        ? menu.products.filter((p) => !p.available).length + soldOutOptions(menuOptions(menu), menu.venues.find((v) => v.id === menu.venueId)?.soldOutOptions).length
        : 0;
    return (
        <>
            <Button
                className={TOUCH}
                variant={out > 0 ? "outline" : "ghost"}
                onClick={() => {
                    setOpen(true);
                    load();
                }}
                data-sold-out-open
            >
                <PackageX aria-hidden />
                <span className="truncate">{t("soldOut.open")}</span>
                {out > 0 ? <span className="rounded-full bg-danger-soft px-1.5 text-xs font-semibold tabular-nums text-danger-ink">{out}</span> : null}
            </Button>
            {open ? <SoldOutDialog menu={menu} onMenu={setMenu} onClose={() => setOpen(false)} onRetry={load} /> : null}
        </>
    );
}

export function SoldOutDialog(props: {
    menu: MenuView | null;
    onMenu: (update: (menu: MenuView | null) => MenuView | null) => void;
    onClose: () => void;
    onRetry: () => void;
}) {
    const t = useHospitalityT();
    const toast = useToast();
    const [query, setQuery] = useState("");
    const [category, setCategory] = useState<string | null>(null);
    const [limit, setLimit] = useState(SOLD_OUT_PAGE);
    const [tab, setTab] = useState<"dishes" | "extras">("dishes");
    const menu = props.menu;
    // While it is open, a dish another station or a till marks shows here at once.
    useHospitalityLive(menu?.venueId ?? null, props.onRetry, ["menu"]);
    const categories = menu?.categories ?? [];
    const nameOf = useMemo(() => new Map(categories.map((c) => [c.id, c.name])), [categories]);
    const out = useMemo(() => (menu?.products ?? []).filter((p) => !p.available), [menu]);
    const found = useMemo(
        () =>
            searchProducts(
                (menu?.products ?? []).filter((p) => p.available && (!category || p.categoryId === category)),
                query,
                (id) => nameOf.get(id) ?? ""
            ),
        [menu, category, query, nameOf]
    );

    const mark = (product: ProductView, available: boolean) => {
        if (!menu?.venueId) return;
        const flip = (on: boolean) =>
            props.onMenu((m) => m && { ...m, products: m.products.map((p) => (p.id === product.id ? { ...p, available: on } : p)) });
        flip(available);
        unwrap(() => setAvailabilityAction({ productId: product.id, venueId: menu.venueId, available }), t("errors.saveFailed"))
            .then(() => toast.show({ title: available ? t("soldOut.backDone", { name: product.name }) : t("soldOut.outDone", { name: product.name }) }))
            .catch((caught: Error) => {
                flip(!available);
                toast.show({ title: t("errors.saveFailed"), body: caught.message });
            });
    };

    const row = (p: ProductView, available: boolean) => (
        <li key={p.id} className={cn("flex min-w-0 items-center gap-3 px-3 py-2", TOUCH_ROW)} data-sold-out-row={p.id}>
            <span className={cn("flex size-8 shrink-0 items-center justify-center rounded-full border text-foreground", TILE_TINT[categoryColor(categories, p.categoryId)])}>
                <CategoryIcon name={categories.find((c) => c.id === p.categoryId)?.icon} />
            </span>
            <span className="flex min-w-0 flex-1 flex-col">
                <span className="truncate font-medium text-foreground" title={p.name}>{p.name}</span>
                <span className="truncate text-xs text-muted-foreground">{nameOf.get(p.categoryId) ?? ""}</span>
            </span>
            {available ? (
                <Button className={cn("shrink-0", TOUCH)} variant="primary" onClick={() => mark(p, true)}>
                    <Check aria-hidden /> <span className="truncate">{t("soldOut.back")}</span>
                </Button>
            ) : (
                <Button className={cn("shrink-0", TOUCH)} variant="outline" onClick={() => mark(p, false)}>
                    <Ban aria-hidden /> <span className="truncate">{t("soldOut.mark")}</span>
                </Button>
            )}
        </li>
    );

    return (
        <Dialog open onOpenChange={(open) => !open && props.onClose()}>
            <DialogContent className="flex max-h-[90dvh] flex-col overflow-hidden sm:max-w-xl">
                <DialogHeader>
                    <DialogTitle>{t("soldOut.title")}</DialogTitle>
                </DialogHeader>
                {menu !== null ? (
                    <SegmentedControl
                        aria-label={t("soldOut.title")}
                        value={tab}
                        onValueChange={(next: string) => setTab(next === "extras" ? "extras" : "dishes")}
                        options={[
                            { value: "dishes", label: t("soldOut.dishes") },
                            { value: "extras", label: t("soldOut.extras") }
                        ]}
                    />
                ) : null}
                {menu === null ? (
                    <div className="flex flex-col items-start gap-2 text-sm text-muted-foreground">
                        {t("errors.loadFailed")}
                        <Button variant="outline" className={TOUCH} onClick={props.onRetry}>{t("actions.retry")}</Button>
                    </div>
                ) : tab === "extras" ? (
                    <SoldOutExtras menu={menu} onMenu={props.onMenu} />
                ) : (
                    <div className="flex min-h-0 flex-col gap-3 overflow-y-auto">
                        <section className="flex min-w-0 flex-col gap-1.5" aria-labelledby="sold-out-now">
                            <h3 id="sold-out-now" className="text-sm font-semibold text-foreground">{t("soldOut.now", { count: out.length })}</h3>
                            {out.length === 0 ? (
                                <p className="rounded-md border border-dashed p-3 text-sm text-muted-foreground">{t("soldOut.none")}</p>
                            ) : (
                                <ul className="flex flex-col divide-y rounded-md border">{out.map((p) => row(p, true))}</ul>
                            )}
                        </section>
                        <section className="flex min-w-0 flex-col gap-1.5" aria-labelledby="sold-out-mark">
                            <h3 id="sold-out-mark" className="text-sm font-semibold text-foreground">{t("soldOut.markTitle")}</h3>
                            <div className="relative">
                                <Search aria-hidden className="pointer-events-none absolute start-2.5 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
                                <Input
                                    value={query}
                                    onChange={(e) => {
                                        setQuery(e.target.value);
                                        setLimit(SOLD_OUT_PAGE);
                                    }}
                                    placeholder={t("soldOut.search")}
                                    aria-label={t("soldOut.search")}
                                    className="ps-8"
                                    maxLength={80}
                                />
                            </div>
                            <div className="flex min-w-0 gap-1.5 overflow-x-auto pb-1" role="group" aria-label={t("menu.categories")}>
                                {[{ id: null as string | null, name: t("menu.all") }, ...categories].map((c) => (
                                    <button
                                        key={c.id ?? "all"}
                                        type="button"
                                        aria-pressed={category === c.id}
                                        onClick={() => {
                                            setCategory(c.id);
                                            setLimit(SOLD_OUT_PAGE);
                                        }}
                                        className={cn(
                                            "flex h-8 max-w-48 shrink-0 items-center rounded-full border px-3 text-sm text-foreground",
                                            TOUCH,
                                            category === c.id ? "border-primary bg-primary/10 font-medium" : "bg-background"
                                        )}
                                    >
                                        <span className="truncate" title={c.name}>{c.name}</span>
                                    </button>
                                ))}
                            </div>
                            {found.length === 0 ? (
                                <p className="p-3 text-sm text-muted-foreground">{t("soldOut.noMatch")}</p>
                            ) : (
                                <ul className="flex flex-col divide-y rounded-md border">{found.slice(0, limit).map((p) => row(p, false))}</ul>
                            )}
                            {found.length > limit ? (
                                <Button variant="ghost" className={cn("self-center", TOUCH)} onClick={() => setLimit(limit + SOLD_OUT_PAGE)}>
                                    {t("soldOut.more", { count: found.length - limit })}
                                </Button>
                            ) : null}
                        </section>
                    </div>
                )}
            </DialogContent>
        </Dialog>
    );
}

/**
 * The Extras tab: options out now first, each with "Back in stock", then the
 * rest of the menu's options found by name or group. Marked for the whole
 * venue, shown at once and put back if the server refuses.
 */
function SoldOutExtras(props: { menu: MenuView; onMenu: (update: (menu: MenuView | null) => MenuView | null) => void; }) {
    const t = useHospitalityT();
    const toast = useToast();
    const [query, setQuery] = useState("");
    const [limit, setLimit] = useState(SOLD_OUT_PAGE);
    const venueId = props.menu.venueId;
    const soldOut = props.menu.venues.find((v) => v.id === venueId)?.soldOutOptions;
    const options = useMemo(() => menuOptions(props.menu), [props.menu]);
    const out = useMemo(() => soldOutOptions(options, soldOut), [options, soldOut]);
    const found = useMemo(() => {
        const outIds = new Set(out.map((o) => o.id));
        return searchOptions(options, query).filter((o) => !outIds.has(o.id));
    }, [options, out, query]);

    const mark = (option: MenuOption, isOut: boolean) => {
        if (!venueId) return;
        const write = (on: boolean) =>
            props.onMenu((m) => m && { ...m, venues: m.venues.map((v) => (v.id !== venueId ? v : { ...v, soldOutOptions: flipOption(v.soldOutOptions, option.id, on) })) });
        write(isOut);
        unwrap(() => setOptionSoldOutAction({ venueId, optionId: option.id, soldOut: isOut }), t("errors.saveFailed"))
            .then(() => toast.show({ title: isOut ? t("soldOut.outDone", { name: option.name }) : t("soldOut.backDone", { name: option.name }) }))
            .catch((caught: Error) => {
                write(!isOut);
                toast.show({ title: t("errors.saveFailed"), body: caught.message });
            });
    };

    const row = (o: MenuOption, isOut: boolean) => (
        <li key={o.id} className={cn("flex min-w-0 items-center gap-3 px-3 py-2", TOUCH_ROW)} data-sold-out-option={o.id}>
            <span className="flex min-w-0 flex-1 flex-col">
                <span className="truncate font-medium text-foreground" title={o.name}>{o.name}</span>
                <span className="truncate text-xs text-muted-foreground" title={o.group}>{o.group}</span>
            </span>
            {isOut ? (
                <Button className={cn("shrink-0", TOUCH)} variant="primary" onClick={() => mark(o, false)}>
                    <Check aria-hidden /> <span className="truncate">{t("soldOut.back")}</span>
                </Button>
            ) : (
                <Button className={cn("shrink-0", TOUCH)} variant="outline" onClick={() => mark(o, true)}>
                    <Ban aria-hidden /> <span className="truncate">{t("soldOut.mark")}</span>
                </Button>
            )}
        </li>
    );

    if (options.length === 0) return <p className="rounded-md border border-dashed p-3 text-sm text-muted-foreground">{t("soldOut.noExtras")}</p>;
    return (
        <div className="flex min-h-0 flex-col gap-3 overflow-y-auto">
            <section className="flex min-w-0 flex-col gap-1.5" aria-labelledby="sold-out-extras-now">
                <h3 id="sold-out-extras-now" className="text-sm font-semibold text-foreground">{t("soldOut.extrasNow", { count: out.length })}</h3>
                {out.length === 0 ? (
                    <p className="rounded-md border border-dashed p-3 text-sm text-muted-foreground">{t("soldOut.noneExtras")}</p>
                ) : (
                    <ul className="flex flex-col divide-y rounded-md border">{out.map((o) => row(o, true))}</ul>
                )}
            </section>
            <section className="flex min-w-0 flex-col gap-1.5" aria-labelledby="sold-out-extras-mark">
                <h3 id="sold-out-extras-mark" className="text-sm font-semibold text-foreground">{t("soldOut.markExtras")}</h3>
                <div className="relative">
                    <Search aria-hidden className="pointer-events-none absolute start-2.5 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
                    <Input
                        value={query}
                        onChange={(e) => {
                            setQuery(e.target.value);
                            setLimit(SOLD_OUT_PAGE);
                        }}
                        placeholder={t("soldOut.searchExtras")}
                        aria-label={t("soldOut.searchExtras")}
                        className="ps-8"
                        maxLength={80}
                    />
                </div>
                {found.length === 0 ? (
                    <p className="p-3 text-sm text-muted-foreground">{t("soldOut.noMatch")}</p>
                ) : (
                    <ul className="flex flex-col divide-y rounded-md border">{found.slice(0, limit).map((o) => row(o, false))}</ul>
                )}
                {found.length > limit ? (
                    <Button variant="ghost" className={cn("self-center", TOUCH)} onClick={() => setLimit(limit + SOLD_OUT_PAGE)}>
                        {t("soldOut.more", { count: found.length - limit })}
                    </Button>
                ) : null}
            </section>
        </div>
    );
}
