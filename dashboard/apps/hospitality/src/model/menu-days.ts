/**
 * Prices by day and hour ("menú del día 12,50 entre semana, 15 el fin de
 * semana", "ración a 8 de noche"): rules on a product, the first one whose
 * days and hours hold now replacing its menu price. A venue's or an area's
 * own price still wins, since a manager who set one meant it for that place.
 *
 * And "make it a meal": a product that names a combo it is part of, so the
 * till offers the combo in its place for the difference.
 *
 * Pure: the till shows the price the server will charge, from the same rules.
 */

import { z } from "zod";
import { readSetMenu } from "./set-menus";
import { inWindow, type Clock } from "./availability";

const minute = z.number().int().min(0).max(1440);

export const dayPriceSchema = z.object({
    /** 0 Sunday .. 6 Saturday. */
    days: z.array(z.number().int().min(0).max(6)).min(1).max(7),
    /** Minutes after midnight; both null is the whole day. */
    from: minute.nullable().default(null),
    to: minute.nullable().default(null),
    price: z.number().int().min(0).max(100_000_000)
});
export const dayPricesSchema = z.array(dayPriceSchema).max(8);
export type DayPrice = z.infer<typeof dayPriceSchema>;

/** Stored rules read total: anything unreadable is none. */
export function readDayPrices(raw: unknown): DayPrice[] {
    const parsed = dayPricesSchema.safeParse(raw ?? []);
    return parsed.success ? parsed.data : [];
}

/** The price `clock` gives: the first rule that holds, else `base`. */
export function priceAt(base: number, rules: readonly DayPrice[] | null | undefined, clock: Clock): number {
    const rule = (rules ?? []).find((r) => inWindow(r.days, r.from, r.to, clock));
    return rule ? rule.price : base;
}

/** The weekend, for the editor's one-tap preset. */
export const WEEKEND = [0, 6] as const;
export const WEEKDAYS = [1, 2, 3, 4, 5] as const;

export interface UpsellOffer {
    readonly setId: string;
    readonly setName: string;
    readonly courseId: string;
    /** What the combo costs more than the product alone; never below 0. */
    readonly extra: number;
}

/**
 * The combo a product's "Make it a meal" opens, with the course it is chosen
 * in: null when the product names none, the combo is gone or sold out, or
 * the combo no longer offers the product.
 */
export function upsellFor(
    product: { readonly id: string; readonly price: number; readonly upsellId?: string | null },
    products: ReadonlyArray<{ readonly id: string; readonly name: string; readonly price: number; readonly available: boolean; readonly setMenu?: unknown }>
): UpsellOffer | null {
    if (!product.upsellId) return null;
    const combo = products.find((p) => p.id === product.upsellId);
    const menu = combo?.available ? readSetMenu(combo.setMenu ?? null) : null;
    const course = menu?.courses.find((c) => c.options.some((o) => o.productId === product.id));
    if (!combo || !menu || !course) return null;
    const supplement = course.options.find((o) => o.productId === product.id)?.supplement ?? 0;
    return { setId: combo.id, setName: combo.name, courseId: course.id, extra: Math.max(0, combo.price + supplement - product.price) };
}
