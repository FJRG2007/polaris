"use client";

/**
 * The phone's way through the menu, the shape restaurant handhelds share: three
 * tabs over the screen (the table, the products, the order), a strip of
 * categories in their own colors, and the products as big tiles - the photo
 * filling the tile and the name on a band under it - where one tap puts the
 * product on the order. The order's count rides on its tab and the total sits
 * in the header, so neither is ever out of sight.
 *
 * The tabs are a phone's (`sm:hidden`): from a tablet up the menu and the order
 * share the screen, and a landscape one keeps the categories down the rail.
 */

import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { TOUCH, TOUCH_ROW } from "./touch";
import { useHospitalityT } from "./i18n";
import { LayoutGrid, ListOrdered, Users } from "lucide-react";
import { Button, cn } from "@polaris/ui";
import type { CategoryView } from "../lib/catalog";
import type { CategoryIcon as CategoryIconName } from "../model/schemas";
import { CategoryIcon } from "./category-icon";
import { categoryColor, categoryStyle } from "./swatch";

/** What a phone shows under the header: the table's details, the menu, or the order. */
export type PdaPane = "table" | "products" | "order";
const PANES: readonly PdaPane[] = ["table", "products", "order"];
const PANE_ICON = { table: Users, products: LayoutGrid, order: ListOrdered } as const;

/** The three tabs over a phone's order screen; the order's tab carries how many lines it holds. */
export function PdaTabs(props: { pane: PdaPane; onPane: (pane: PdaPane) => void; count: number; waiting: number }) {
    const t = useHospitalityT();
    const refs = useRef<Array<HTMLButtonElement | null>>([]);
    // Arrow keys move between the tabs, as a tab list does everywhere else.
    const onKey = (event: KeyboardEvent, index: number) => {
        const step = event.key === "ArrowRight" ? 1 : event.key === "ArrowLeft" ? -1 : 0;
        if (!step) return;
        event.preventDefault();
        const next = (index + step + PANES.length) % PANES.length;
        props.onPane(PANES[next]!);
        refs.current[next]?.focus();
    };
    return (
        // A light track in the dashboard's segmented style: the open tab lifted on it, no rule under it.
        <div data-pda-tabs role="tablist" aria-label={t("pda.tabs")} className="mx-3 mt-2 grid shrink-0 grid-cols-3 gap-1 rounded-lg bg-muted p-1 sm:hidden">
            {PANES.map((pane, index) => {
                const Icon = PANE_ICON[pane];
                const selected = props.pane === pane;
                return (
                    <button
                        key={pane}
                        ref={(el) => { refs.current[index] = el; }}
                        type="button"
                        role="tab"
                        data-pda-tab={pane}
                        aria-selected={selected}
                        tabIndex={selected ? 0 : -1}
                        onClick={() => props.onPane(pane)}
                        onKeyDown={(e) => onKey(e, index)}
                        className={cn(
                            "flex min-w-0 items-center justify-center gap-1.5 rounded-md border px-1 text-sm font-medium outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring max-sm:min-h-11",
                            selected ? "border-border-strong bg-background text-foreground shadow-sm" : "border-transparent text-muted-foreground hover:text-foreground"
                        )}
                    >
                        <Icon className="size-5 shrink-0" aria-hidden />
                        <span className="min-w-0 truncate">{t(`pda.${pane}`)}</span>
                        {pane === "order" && props.count > 0 ? (
                            <span className={cn("shrink-0 rounded-full px-1.5 text-xs tabular-nums", selected ? "bg-primary text-primary-foreground" : "bg-foreground/10 text-foreground")} data-pda-count>
                                {props.count}
                            </span>
                        ) : null}
                        {pane === "order" && props.waiting > 0 ? <span className="sr-only">{t("offline.waiting", { count: props.waiting })}</span> : null}
                    </button>
                );
            })}
        </div>
    );
}

/**
 * The categories as a strip of chips in their own colors, each with its icon
 * (or picture) and its name, so none is told apart by color alone; the open
 * one is ringed in the theme's ink and pressed for a screen reader. One row
 * that scrolls sideways, so on a phone the product list keeps the height.
 */
export function CategoryChips(props: { categories: readonly CategoryView[]; current: string | null; basic: boolean; onPick: (categoryId: string) => void; className?: string }) {
    const t = useHospitalityT();
    return (
        <div
            data-category-chips
            role="group"
            aria-label={t("menu.categories")}
            className={cn("grid min-w-0 auto-cols-max grid-flow-col gap-1.5 overflow-x-auto p-1", props.className)}
        >
            {props.categories.map((c) => {
                const current = c.id === props.current;
                return (
                    <button
                        key={c.id}
                        type="button"
                        aria-pressed={current}
                        onClick={() => props.onPick(c.id)}
                        style={categoryStyle(categoryColor(props.categories, c.id))}
                        className={cn(
                            "flex min-w-24 max-w-48 items-center gap-2 rounded-lg border px-3 py-1.5 text-start font-bold transition-transform duration-100 active:scale-[0.97] motion-reduce:active:scale-100 max-sm:min-h-12",
                            TOUCH_ROW, props.basic ? "text-base" : "text-sm",
                            current ? "ring-2 ring-foreground ring-offset-2 ring-offset-background" : null
                        )}
                    >
                        {c.imageUrl ? (
                            // eslint-disable-next-line @next/next/no-img-element
                            <img src={c.imageUrl} alt="" aria-hidden loading="lazy" decoding="async" width={24} height={24} className="size-6 shrink-0 rounded-full object-cover" onError={(e) => { e.currentTarget.hidden = true; }} />
                        ) : (
                            <CategoryIcon name={c.icon} className="size-5 shrink-0" />
                        )}
                        <span className="min-w-0 truncate" title={c.name}>{c.name}</span>
                    </button>
                );
            })}
        </div>
    );
}

/**
 * One product on the order screen. With a photo, the photo fills the tile in a
 * fixed 4:3 box (nothing moves when it arrives) and the name sits on a band of
 * the category's color under it; without one, or when the photo fails, the
 * whole tile is the category's color with its icon and the name large - never
 * an empty box. Photos load lazily, decode off the main thread, and come from
 * the browser's cache once seen.
 */
export function ProductTile(props: {
    imageUrl: string | null;
    hue: string;
    icon: CategoryIconName | undefined;
    /** The name as drawn (a search highlights the match). */
    name: ReactNode;
    title: string;
    /** The price, or why it cannot be sold now. */
    price: string;
    selling: boolean;
    basic: boolean;
    onAdd: () => void;
    /** Under the name: an allergen clash with the table. */
    note?: ReactNode;
}) {
    const [broken, setBroken] = useState(false);
    useEffect(() => setBroken(false), [props.imageUrl]);
    const photo = Boolean(props.imageUrl) && !broken;
    const fill = categoryStyle(props.hue);
    return (
        <button
            type="button"
            data-product-tile={photo ? "photo" : "plain"}
            disabled={!props.selling}
            onClick={props.onAdd}
            title={props.title}
            style={photo ? { borderColor: fill.borderColor } : fill}
            className={cn(
                "relative flex min-w-0 flex-col overflow-hidden rounded-xl border text-start transition-transform duration-100 active:scale-[0.97] disabled:cursor-not-allowed motion-reduce:active:scale-100",
                !props.selling && "opacity-50 saturate-0"
            )}
        >
            <span className="absolute end-1.5 top-1.5 z-10 whitespace-nowrap rounded-md bg-background/90 px-1.5 py-0.5 text-xs font-semibold tabular-nums text-foreground">{props.price}</span>
            {photo ? (
                <>
                    <span className="relative block aspect-[4/3] w-full shrink-0 bg-muted">
                        {/* eslint-disable-next-line @next/next/no-img-element */}
                        <img src={props.imageUrl!} alt="" loading="lazy" decoding="async" width={320} height={240} className="absolute inset-0 size-full object-cover" onError={() => setBroken(true)} />
                    </span>
                    <span className="flex min-w-0 flex-1 flex-col justify-center gap-1 px-2 py-1.5" style={fill}>
                        <span className={cn("line-clamp-2 w-full whitespace-normal break-words font-bold leading-tight", props.basic ? "text-base" : "text-sm")}>{props.name}</span>
                        {props.note}
                    </span>
                </>
            ) : (
                <span className="flex min-h-[7.5rem] min-w-0 flex-1 flex-col justify-between gap-2 p-2.5">
                    <CategoryIcon name={props.icon} className="size-8 shrink-0" />
                    <span className={cn("line-clamp-3 w-full whitespace-normal break-words font-bold leading-tight", props.basic ? "text-xl" : "text-lg")}>{props.name}</span>
                    {props.note}
                </span>
            )}
        </button>
    );
}

/**
 * "How many": 1 to 9 over the foot of the menu, the next product tapped goes
 * on the order that many times and the strip goes back to one. From a tablet
 * up; a phone sets the quantity on the order, where nine 44 px keys fit.
 * Labelled on screen and each key reads "x2", so nobody has to guess that the
 * row of digits is a quantity rather than a table or a page.
 */
export function QuantityStrip(props: { value: number; onChange: (next: number) => void }) {
    const t = useHospitalityT();
    return (
        <div data-quantity-strip className="pointer-events-none sticky bottom-0 col-span-full hidden justify-center pt-1 sm:flex">
            <div className="pointer-events-auto flex min-w-0 max-w-full flex-wrap items-center justify-center gap-0.5 rounded-xl border bg-background/95 p-1 shadow-lg backdrop-blur" role="group" aria-label={t("order.quantityNext")}>
                <span className="shrink-0 px-2 text-sm font-medium text-muted-foreground" aria-hidden>
                    {t("order.quantityNext")}
                </span>
                {[1, 2, 3, 4, 5, 6, 7, 8, 9].map((n) => (
                    <Button
                        key={n}
                        type="button"
                        size="sm"
                        variant={props.value === n ? "primary" : "ghost"}
                        className={cn("min-w-9 shrink-0 tabular-nums", TOUCH)}
                        aria-pressed={props.value === n}
                        aria-label={t("order.quantityTimes", { count: n })}
                        onClick={() => props.onChange(props.value === n ? 1 : n)}
                    >
                        x{n}
                    </Button>
                ))}
            </div>
        </div>
    );
}

/**
 * A landscape screen's categories, down the left edge in their own colors, the
 * open one ringed (and named as current to a screen reader), so it never relies
 * on color alone. The products fill the middle and the order the right.
 */
export function CategoryRail(props: { categories: readonly CategoryView[]; current: string | null; basic: boolean; onPick: (categoryId: string) => void }) {
    const t = useHospitalityT();
    return (
        <nav data-category-rail className="hidden min-h-0 flex-col gap-1.5 overflow-y-auto border-e p-2 lg:flex lg:[grid-area:rail]" aria-label={t("menu.categories")}>
            {props.categories.map((c) => {
                const current = c.id === props.current;
                return (
                    <button
                        key={c.id}
                        type="button"
                        aria-current={current ? "true" : undefined}
                        onClick={() => props.onPick(c.id)}
                        style={categoryStyle(categoryColor(props.categories, c.id))}
                        className={cn(
                            "flex min-w-0 shrink-0 items-center gap-2 rounded-lg border px-3 text-start font-bold transition-transform duration-100 active:scale-[0.97] motion-reduce:active:scale-100",
                            TOUCH_ROW, "py-2.5", props.basic ? "text-base" : "text-sm",
                            current ? "ring-2 ring-foreground ring-offset-2 ring-offset-background" : null
                        )}
                    >
                        <CategoryIcon name={c.icon} className="size-4 shrink-0" />
                        <span className="line-clamp-2 min-w-0 whitespace-normal break-words leading-tight" title={c.name}>{c.name}</span>
                    </button>
                );
            })}
        </nav>
    );
}
