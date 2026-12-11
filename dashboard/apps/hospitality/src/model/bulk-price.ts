/**
 * Bulk price changes: which products a change covers, what each one's price
 * becomes, and the list of old and new prices the screen shows before anything
 * is written. The server applies exactly the list the person saw: it sends the
 * prices it previewed and the server refuses if any of them has moved since.
 *
 * Every amount is integer cents. Pure.
 */

import { fold } from "./catalog-csv";
import { roundCents } from "./pricing";

/**
 * How the new price is rounded, always to the nearest (half up):
 * - none: to the cent
 * - step5 / step10 / step50 / step100: to 0.05, 0.10, 0.50, 1.00
 * - end9: a price ending in 9 cents (3.47 -> 3.49, 3.43 -> 3.39)
 * - end99: a price ending in .99 (12.40 -> 11.99, 12.60 -> 12.99)
 */
export const ROUNDING_RULES = ["none", "step5", "step10", "step50", "step100", "end9", "end99"] as const;
export type RoundingRule = (typeof ROUNDING_RULES)[number];

export const BULK_KINDS = ["percent", "amount", "set"] as const;

export interface BulkChange {
    /**
     * percent: `value` in basis points (500 = +5 %, -1000 = -10 %). amount:
     * `value` in cents added (or taken off). set: every price becomes `value`
     * cents, as typed - the rounding rule does not touch a price set by hand.
     */
    readonly kind: (typeof BULK_KINDS)[number];
    readonly value: number;
    readonly rule: RoundingRule;
}

const STEPS: Partial<Record<RoundingRule, number>> = { none: 1, step5: 5, step10: 10, step50: 50, step100: 100 };

/** Nearest value of the form k * step + end, never below `end` unless the price is zero. */
function nearest(raw: number, step: number, end: number): number {
    if (raw <= 0) return 0;
    const k = Math.floor((raw - end + step / 2) / step);
    return Math.max(end, k * step + end);
}

export function roundPrice(raw: number, rule: RoundingRule): number {
    const value = Math.max(0, Math.round(raw));
    const step = STEPS[rule];
    if (step) return nearest(value, step, 0);
    if (rule === "end9") return nearest(value, 10, 9);
    return nearest(value, 100, 99);
}

export function applyBulkChange(price: number, change: BulkChange): number {
    if (change.kind === "set") return Math.max(0, Math.round(change.value));
    const raw = change.kind === "percent" ? price + roundCents((price * change.value) / 10_000) : price + change.value;
    return roundPrice(Math.max(0, raw), change.rule);
}

/** What a change covers. Every filter given must hold; none given is the whole menu. */
export interface BulkSelection {
    readonly categoryIds?: readonly string[];
    readonly search?: string;
    /** The products picked one by one on the menu; given, nothing else is covered. */
    readonly productIds?: ReadonlySet<string>;
    /** Products the person took out of the list by hand. */
    readonly excluded?: ReadonlySet<string>;
}

export interface PricedProduct {
    readonly id: string;
    readonly categoryId: string;
    readonly name: string;
    readonly sku: string | null;
    /** The shared menu's price (not a venue's own). */
    readonly menuPrice: number;
}

export interface PreviewRow {
    readonly id: string;
    readonly name: string;
    readonly from: number;
    readonly to: number;
    /** Left out by hand: shown, not applied. */
    readonly excluded: boolean;
}

/** Text as searched and compared: accents and case set aside, spacing collapsed. */
export const foldText = (value: string) => fold(value).replace(/\s+/g, " ");

export function selectProducts<P extends PricedProduct>(products: readonly P[], selection: BulkSelection): P[] {
    const categories = selection.categoryIds?.length ? new Set(selection.categoryIds) : null;
    const search = foldText(selection.search ?? "");
    return products.filter(
        (p) =>
            (!selection.productIds || selection.productIds.has(p.id)) &&
            (!categories || categories.has(p.categoryId)) &&
            (!search || foldText(p.name).includes(search) || (p.sku ?? "").toLowerCase().includes(search))
    );
}

/** The old -> new list, in menu order. Products whose price would not move are left out. */
export function previewBulkChange(products: readonly PricedProduct[], selection: BulkSelection, change: BulkChange): PreviewRow[] {
    return selectProducts(products, selection)
        .map((p) => ({ id: p.id, name: p.name, from: p.menuPrice, to: applyBulkChange(p.menuPrice, change), excluded: selection.excluded?.has(p.id) ?? false }))
        .filter((row) => row.to !== row.from);
}

/** One reverted price: what it was, what the change made it. */
export interface PriceStep {
    readonly id: string;
    readonly from: number;
    readonly to: number;
}

/**
 * Undo of a change: each product goes back to its old price only if it still
 * has the price the change gave it. One someone edited since keeps the edit.
 */
export function planUndo(steps: readonly PriceStep[], now: ReadonlyMap<string, number>) {
    const revert: PriceStep[] = [];
    const kept: string[] = [];
    for (const step of steps) {
        if (now.get(step.id) === step.to) revert.push({ id: step.id, from: step.to, to: step.from });
        else kept.push(step.id);
    }
    return { revert, kept };
}
