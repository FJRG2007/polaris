"use client";

/**
 * The phone's way through the menu, as handhelds of the trade do it (Toast Go,
 * Agora, Revo, Last.app, ICG, Numier): the categories as big tiles first, a tap
 * opens that category's products, a product with options opens them, and the
 * waiter lands back on the products to add the next one. The order stays one
 * tap away in the bar under the menu the whole time, never covered.
 *
 * Only a phone draws these (`sm:hidden`): from a tablet up the categories sit
 * in a row of chips over the products, both on screen at once.
 */

import { TOUCH, TOUCH_ROW } from "./touch";
import { useHospitalityT } from "./i18n";
import { ArrowLeft } from "lucide-react";
import { Button, cn } from "@polaris/ui";
import type { CategoryView } from "../lib/catalog";
import { SOLID, categoryColor } from "./swatch";

/** The categories as tiles, two to a row, with how many products each holds. */
export function CategoryTiles(props: {
    categories: readonly CategoryView[];
    /** Products per category id, counting only the ones on the menu here. */
    counts: ReadonlyMap<string, number>;
    basic: boolean;
    hidden: boolean;
    onPick: (categoryId: string) => void;
}) {
    const t = useHospitalityT();
    return (
        <div data-pda-categories className={cn("grid min-h-0 flex-1 auto-rows-min grid-cols-2 gap-2 overflow-y-auto p-3 sm:hidden", props.hidden && "hidden")} role="group" aria-label={t("menu.categories")}>
            {props.categories.map((c) => (
                <button
                    key={c.id}
                    type="button"
                    onClick={() => props.onPick(c.id)}
                    className={cn(
                        "flex min-w-0 items-end gap-3 rounded-xl border p-3 text-start transition-transform duration-100 active:scale-[0.97] motion-reduce:active:scale-100",
                        props.basic ? "min-h-24 text-lg" : "min-h-20 text-base",
                        SOLID[categoryColor(props.categories, c.id)]
                    )}
                >
                    {c.imageUrl ? (
                        // eslint-disable-next-line @next/next/no-img-element
                        <img src={c.imageUrl} alt="" aria-hidden className="size-10 shrink-0 rounded-full object-cover" onError={(e) => { e.currentTarget.hidden = true; }} />
                    ) : null}
                    <span className="flex min-w-0 flex-1 flex-col">
                        <span className="line-clamp-2 whitespace-normal break-words font-bold leading-snug" title={c.name}>{c.name}</span>
                        <span className="text-xs tabular-nums">{t("order.productCount", { count: props.counts.get(c.id) ?? 0 })}</span>
                    </span>
                </button>
            ))}
        </div>
    );
}

/** Over a category's products on a phone: the way back to every category, and what is open. */
export function CategoryCrumb(props: { name: string | null; hidden: boolean; onBack: (() => void) | null }) {
    const t = useHospitalityT();
    return (
        <div data-pda-crumb className={cn("flex min-w-0 shrink-0 items-center gap-2 border-b px-3 py-1.5 sm:hidden", props.hidden && "hidden")}>
            {props.onBack ? (
                <Button className={cn("shrink-0", TOUCH)} variant="outline" onClick={props.onBack}>
                    <ArrowLeft aria-hidden /> {t("order.categoriesBack")}
                </Button>
            ) : null}
            {props.name ? <span className="min-w-0 flex-1 truncate font-semibold" title={props.name}>{props.name}</span> : null}
        </div>
    );
}

/**
 * "How many": 1 to 9 over the foot of the menu, the next product tapped goes
 * on the order that many times and the strip goes back to one. From a tablet
 * up; a phone sets the quantity on the order, where nine 44 px keys fit.
 */
export function QuantityStrip(props: { value: number; onChange: (next: number) => void }) {
    const t = useHospitalityT();
    return (
        <div data-quantity-strip className="pointer-events-none sticky bottom-0 col-span-full hidden justify-center pt-1 sm:flex">
            <div className="pointer-events-auto flex min-w-0 max-w-full flex-wrap justify-center gap-0.5 rounded-xl border bg-background/95 p-1 shadow-lg backdrop-blur" role="group" aria-label={t("order.quantityNext")}>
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
                        {n}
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
                        className={cn(
                            "flex min-w-0 shrink-0 items-center rounded-lg border px-3 text-start font-bold transition-transform duration-100 active:scale-[0.97] motion-reduce:active:scale-100",
                            TOUCH_ROW, "py-2.5", props.basic ? "text-base" : "text-sm",
                            SOLID[categoryColor(props.categories, c.id)],
                            current ? "ring-2 ring-foreground ring-offset-2 ring-offset-background" : null
                        )}
                    >
                        <span className="line-clamp-2 min-w-0 whitespace-normal break-words leading-tight" title={c.name}>{c.name}</span>
                    </button>
                );
            })}
        </nav>
    );
}
