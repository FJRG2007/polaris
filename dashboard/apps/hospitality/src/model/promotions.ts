/**
 * Promotions on a check: buy N pay M (2x1, 3x2), a combo of dishes at a fixed
 * price, a percent or an amount off, each optionally limited to some products
 * or categories, to days and hours (happy hour, read at the moment each line
 * was ordered), to dates, to a channel, to a code, or applied by hand.
 *
 * By default a check gets the single promotion that saves the most; a venue
 * that stacks them applies each in turn to the lines no earlier one touched.
 * A line with a discount of its own takes no promotion.
 *
 * Pure and deterministic: the same lines in any order give the same result,
 * every amount is integer cents and no line is ever taken below zero.
 */

import { z } from "zod";
import { clockAt, inDates, inWindow, startedOn, CHANNELS, type Channel } from "./availability";
import { allocate, discountOf, unitWithModifiers, type PricedModifier } from "./pricing";

export const PROMOTION_KINDS = ["multibuy", "combo", "percent", "amount"] as const;
export type PromotionKind = (typeof PROMOTION_KINDS)[number];
export const STACKING = ["best", "stack"] as const;
export type Stacking = (typeof STACKING)[number];

const ids = z.array(z.string().uuid()).max(500);
const slotSchema = z.object({ productIds: ids.default([]), categoryIds: ids.default([]) });
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

/** The promotion a manager saves. `value`: percent in basis points, amount or combo price in cents. */
export const promotionSchema = z
    .object({
        name: z.string().trim().min(1).max(60),
        kind: z.enum(PROMOTION_KINDS),
        value: z.number().int().min(0).max(10_000_000),
        buy: z.number().int().min(0).max(20).default(0),
        pay: z.number().int().min(0).max(19).default(0),
        productIds: ids.default([]),
        categoryIds: ids.default([]),
        slots: z.array(slotSchema).max(8).default([]),
        days: z.array(z.number().int().min(0).max(6)).max(7).default([]),
        fromMinute: z.number().int().min(0).max(1439).nullable().default(null),
        toMinute: z.number().int().min(0).max(1439).nullable().default(null),
        startsOn: day.nullable().default(null),
        endsOn: day.nullable().default(null),
        channels: z.array(z.enum(CHANNELS)).max(3).default([]),
        code: z
            .string()
            .trim()
            .toUpperCase()
            .max(30)
            .nullable()
            .default(null)
            .transform((c) => c || null),
        manual: z.boolean().default(false),
        roles: z
            .array(z.enum(["manager", "cashier", "waiter", "bar"]))
            .max(4)
            .default([]),
        active: z.boolean().default(true),
        /** The areas it runs in (happy hour at the bar only); empty: the whole venue. */
        areaIds: ids.max(100).default([])
    })
    .superRefine((p, ctx) => {
        if (p.kind === "multibuy" && !(p.buy >= 2 && p.pay >= 1 && p.pay < p.buy))
            ctx.addIssue({ code: "custom", path: ["buy"], message: "multibuy" });
        if (p.kind === "combo" && p.slots.length < 2)
            ctx.addIssue({ code: "custom", path: ["slots"], message: "combo" });
        if (p.kind === "percent" && (p.value < 1 || p.value > 10_000))
            ctx.addIssue({ code: "custom", path: ["value"], message: "percent" });
        if (p.kind === "amount" && p.value < 1)
            ctx.addIssue({ code: "custom", path: ["value"], message: "amount" });
        if (p.startsOn && p.endsOn && p.startsOn > p.endsOn)
            ctx.addIssue({ code: "custom", path: ["endsOn"], message: "dates" });
    });
export type PromotionInput = z.infer<typeof promotionSchema>;

export interface Promotion {
    readonly id: string;
    readonly name: string;
    readonly kind: PromotionKind | string;
    readonly value: number;
    readonly buy: number;
    readonly pay: number;
    readonly productIds: readonly string[];
    readonly categoryIds: readonly string[];
    readonly slots: ReadonlyArray<{
        readonly productIds: readonly string[];
        readonly categoryIds: readonly string[];
    }>;
    readonly days: readonly number[];
    readonly fromMinute: number | null;
    readonly toMinute: number | null;
    readonly startsOn: string | null;
    readonly endsOn: string | null;
    readonly channels: readonly string[];
    readonly code: string | null;
    readonly manual: boolean;
    readonly active: boolean;
    readonly position: number;
    /** The areas it runs in; empty or absent: the whole venue. */
    readonly areaIds?: readonly string[];
}

export interface PromoLine {
    readonly id: string;
    readonly productId: string | null;
    readonly categoryId: string | null;
    readonly unitPrice: number;
    readonly quantity: number;
    readonly modifiers?: readonly PricedModifier[] | null;
    /** A line with a discount of its own (or a comp, a void) takes no promotion. */
    readonly discount?: unknown;
    readonly status?: string;
    /** When it was ordered (ms), for happy hours. */
    readonly orderedAt: number;
}

export interface PromoContext {
    readonly channel: Channel;
    readonly zone: string;
    /** The code typed on this check, if any. */
    readonly code?: string | null;
    /** Manual promotions applied to this check. */
    readonly manualIds?: readonly string[];
    readonly stacking?: Stacking | string;
    /** The area the check is in (its table's room's), null for none: an offer for some areas skips it. */
    readonly areaId?: string | null;
}

export interface PromoResult {
    /** Line id -> what comes off it and the promotion's name. Lines not here get nothing. */
    readonly lines: ReadonlyMap<string, { readonly off: number; readonly name: string }>;
    readonly applied: ReadonlyArray<{
        readonly id: string;
        readonly name: string;
        readonly off: number;
    }>;
}

interface Unit {
    readonly lineId: string;
    readonly price: number;
}

function matches(
    sel: { readonly productIds: readonly string[]; readonly categoryIds: readonly string[] },
    line: PromoLine
): boolean {
    if (sel.productIds.length === 0 && sel.categoryIds.length === 0) return true;
    return (
        (line.productId !== null && sel.productIds.includes(line.productId)) ||
        (line.categoryId !== null && sel.categoryIds.includes(line.categoryId))
    );
}

/** Whether `promo` may touch `line` on this check. */
export function eligible(promo: Promotion, line: PromoLine, ctx: PromoContext): boolean {
    if (!promo.active || line.status === "void" || line.discount) return false;
    if (line.quantity <= 0 || unitWithModifiers(line) <= 0) return false;
    if (promo.channels.length > 0 && !promo.channels.includes(ctx.channel)) return false;
    if (promo.code && promo.code !== (ctx.code ?? "").trim().toUpperCase()) return false;
    if (promo.manual && !(ctx.manualIds ?? []).includes(promo.id)) return false;
    if (
        promo.areaIds &&
        promo.areaIds.length > 0 &&
        !(ctx.areaId && promo.areaIds.includes(ctx.areaId))
    )
        return false;
    const clock = clockAt(line.orderedAt, ctx.zone);
    if (
        !inDates(promo.startsOn, promo.endsOn, startedOn(promo.fromMinute, promo.toMinute, clock)) ||
        !inWindow(promo.days, promo.fromMinute, promo.toMinute, clock)
    )
        return false;
    return promo.kind === "combo"
        ? promo.slots.some((s) => matches(s, line))
        : matches(promo, line);
}

/** Every unit (one per quantity), dearest first; ties by line id, so the input order never matters. */
function unitsOf(lines: readonly PromoLine[]): Unit[] {
    return lines
        .flatMap((l) =>
            Array.from({ length: Math.min(l.quantity, 1000) }, () => ({
                lineId: l.id,
                price: unitWithModifiers(l)
            }))
        )
        .sort(
            (a, b) => b.price - a.price || (a.lineId < b.lineId ? -1 : a.lineId > b.lineId ? 1 : 0)
        );
}

function add(into: Map<string, number>, lineId: string, off: number) {
    if (off > 0) into.set(lineId, (into.get(lineId) ?? 0) + off);
}

/** What one promotion takes off each of `lines` (already eligible). */
export function promotionOff(promo: Promotion, lines: readonly PromoLine[]): Map<string, number> {
    const out = new Map<string, number>();
    if (promo.kind === "percent") {
        for (const l of lines)
            add(
                out,
                l.id,
                discountOf(unitWithModifiers(l) * l.quantity, {
                    kind: "percent",
                    value: promo.value,
                    reason: ""
                })
            );
    } else if (promo.kind === "amount") {
        for (const l of lines)
            add(out, l.id, Math.min(promo.value, unitWithModifiers(l)) * l.quantity);
    } else if (
        promo.kind === "multibuy" &&
        promo.buy >= 2 &&
        promo.pay >= 1 &&
        promo.pay < promo.buy
    ) {
        // Dearest first, in groups of `buy`: the cheapest of each full group are free.
        const units = unitsOf(lines);
        const groups = Math.floor(units.length / promo.buy);
        for (let g = 0; g < groups; g += 1) {
            for (let k = promo.pay; k < promo.buy; k += 1) {
                const unit = units[g * promo.buy + k];
                if (unit) add(out, unit.lineId, unit.price);
            }
        }
    } else if (promo.kind === "combo" && promo.slots.length >= 2) {
        const byId = new Map(lines.map((l) => [l.id, l]));
        const free = unitsOf(lines);
        for (;;) {
            const picked: number[] = [];
            for (const slot of promo.slots) {
                const at = free.findIndex(
                    (u, i) => !picked.includes(i) && matches(slot, byId.get(u.lineId)!)
                );
                if (at < 0) break;
                picked.push(at);
            }
            if (picked.length < promo.slots.length) break;
            const units = picked.map((i) => free[i]!);
            const sum = units.reduce((s, u) => s + u.price, 0);
            if (sum <= promo.value) break;
            const shares = allocate(
                sum - promo.value,
                units.map((u) => u.price)
            );
            units.forEach((u, i) => add(out, u.lineId, shares[i] ?? 0));
            for (const i of [...picked].sort((a, b) => b - a)) free.splice(i, 1);
        }
    }
    // Never more than the line itself.
    for (const l of lines) {
        const off = out.get(l.id);
        if (off !== undefined) out.set(l.id, Math.min(off, unitWithModifiers(l) * l.quantity));
    }
    return out;
}

const total = (m: ReadonlyMap<string, number>) => [...m.values()].reduce((a, b) => a + b, 0);

function byPriority(a: Promotion, b: Promotion): number {
    return a.position - b.position || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
}

/** The promotions on a check: the best single one, or each in turn when the venue stacks them. */
export function applyPromotions(
    lines: readonly PromoLine[],
    promotions: readonly Promotion[],
    ctx: PromoContext
): PromoResult {
    const ordered = [...promotions].filter((p) => p.active).sort(byPriority);
    const result = new Map<string, { off: number; name: string }>();
    const applied: Array<{ id: string; name: string; off: number }> = [];
    if (ctx.stacking === "stack") {
        let left = [...lines];
        for (const promo of ordered) {
            const off = promotionOff(
                promo,
                left.filter((l) => eligible(promo, l, ctx))
            );
            if (total(off) <= 0) continue;
            for (const [id, amount] of off) result.set(id, { off: amount, name: promo.name });
            applied.push({ id: promo.id, name: promo.name, off: total(off) });
            left = left.filter((l) => !off.has(l.id));
        }
        return { lines: result, applied };
    }
    let best: { promo: Promotion; off: Map<string, number>; sum: number } | null = null;
    for (const promo of ordered) {
        const off = promotionOff(
            promo,
            lines.filter((l) => eligible(promo, l, ctx))
        );
        const sum = total(off);
        if (sum > 0 && (!best || sum > best.sum)) best = { promo, off, sum };
    }
    if (best) {
        for (const [id, amount] of best.off) result.set(id, { off: amount, name: best.promo.name });
        applied.push({ id: best.promo.id, name: best.promo.name, off: best.sum });
    }
    return { lines: result, applied };
}

/** The area surcharge on a line: percent (basis points) of the unit, or cents per item, times the quantity. */
export function surchargeOf(
    unit: number,
    quantity: number,
    area: { readonly surchargeKind: string; readonly surchargeValue: number } | null
): number {
    if (!area || unit <= 0 || quantity <= 0 || area.surchargeValue <= 0) return 0;
    if (area.surchargeKind === "percent")
        return discountOf(unit * quantity, {
            kind: "percent",
            value: area.surchargeValue,
            reason: ""
        });
    if (area.surchargeKind === "amount") return area.surchargeValue * quantity;
    return 0;
}
