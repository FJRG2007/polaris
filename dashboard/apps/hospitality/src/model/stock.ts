/**
 * Stock arithmetic: what a recipe costs and leaves as margin, what a sold line
 * takes out, when an item crosses its low-stock threshold, which dishes can no
 * longer be made, what a count found, what a delivery does to the cost, and
 * what to order.
 *
 * Rules this file holds (and the server follows):
 * - A sold product with a recipe takes its recipe per unit sold, plus the
 *   recipe of each chosen option. A product with no recipe but sold as a
 *   stock item for resale (a bottle of beer) takes one of that item.
 * - The low-stock alert is raised once per crossing: when on-hand falls to the
 *   threshold or below, and not again until it has risen above it.
 * - Cost is the weighted average: a delivery mixes its price with what is on
 *   hand at the old cost. Nothing on hand (or less than nothing): the new price.
 *
 * Pure: the screens and the server share it.
 */

import { costOf, roundQuantity, unitFactor, type StockUnit } from "./stock-units";

export const MOVEMENT_KINDS = ["sale", "waste", "purchase", "adjust", "count"] as const;
export type MovementKind = (typeof MOVEMENT_KINDS)[number];

/** What a recipe row needs of an item to cost it. */
export interface CostedRow {
    /** Base units per one sold. */
    readonly quantity: number;
    readonly unit: StockUnit;
    /** Cents per one of the item's unit. */
    readonly cost: number;
}

/** A recipe's cost in cents, rounded once at the end. */
export function recipeCost(rows: readonly CostedRow[]): number {
    return Math.round(rows.reduce((sum, row) => sum + costOf(row.quantity, row.unit, row.cost), 0));
}

/** The price without its tax, in cents (what the venue keeps of it). */
export function netPrice(price: number, taxRateBp: number, taxIncluded: boolean): number {
    return taxIncluded ? Math.round((price * 10_000) / (10_000 + taxRateBp)) : price;
}

/**
 * The gross margin in basis points of the price without tax: 7000 = 70 %.
 * Null when there is no price to keep a margin of.
 */
export function marginBp(price: number, taxRateBp: number, taxIncluded: boolean, cost: number): number | null {
    const net = netPrice(price, taxRateBp, taxIncluded);
    if (net <= 0) return null;
    return Math.round(((net - cost) * 10_000) / net);
}

export interface RecipeRow {
    readonly productId: string;
    /** "" for the product itself, or the id of one of its options. */
    readonly optionId: string;
    readonly itemId: string;
    readonly quantity: number;
}

export interface ResaleLink {
    readonly productId: string;
    readonly itemId: string;
    readonly unit: StockUnit;
}

export interface SoldLine {
    readonly id: string;
    readonly productId: string | null;
    readonly quantity: number;
    /** The options chosen, as stored on the line: by id where it was kept, else by name; `count` when chosen more than once. */
    readonly modifiers: ReadonlyArray<{ readonly id?: string; readonly name: string; readonly count?: number }>;
}

export interface Take {
    readonly lineId: string;
    readonly itemId: string;
    /** Base units, positive: what leaves the stock. */
    readonly quantity: number;
}

/**
 * What each line takes out. `options` names each product's options, so a
 * line's chosen option (stored by name) finds its own recipe; an option with
 * the same name in two groups is read as the first.
 */
export function consumption(
    lines: readonly SoldLine[],
    recipes: readonly RecipeRow[],
    resale: readonly ResaleLink[],
    options: ReadonlyMap<string, ReadonlyArray<{ readonly id: string; readonly name: string }>>
): Take[] {
    const byKey = new Map<string, RecipeRow[]>();
    for (const row of recipes) {
        const key = `${row.productId}:${row.optionId}`;
        byKey.set(key, [...(byKey.get(key) ?? []), row]);
    }
    const sold = new Map(resale.map((r) => [r.productId, r]));
    const takes: Take[] = [];
    for (const line of lines) {
        if (!line.productId || line.quantity <= 0) continue;
        const per = new Map<string, number>();
        const add = (itemId: string, quantity: number) => per.set(itemId, (per.get(itemId) ?? 0) + quantity);
        const own = byKey.get(`${line.productId}:`) ?? [];
        if (own.length > 0) for (const row of own) add(row.itemId, row.quantity);
        else {
            const link = sold.get(line.productId);
            if (link) add(link.itemId, unitFactor(link.unit));
        }
        const known = options.get(line.productId) ?? [];
        for (const chosen of line.modifiers) {
            // By the option's id where the line kept it, else by its name (lines taken before ids were kept).
            const option = known.find((o) => (chosen.id ? o.id === chosen.id : o.name === chosen.name));
            if (!option) continue;
            // An option chosen twice ("double meat") takes its stock twice.
            const times = Math.max(1, chosen.count ?? 1);
            for (const row of byKey.get(`${line.productId}:${option.id}`) ?? []) add(row.itemId, row.quantity * times);
        }
        for (const [itemId, quantity] of per) {
            const total = roundQuantity(quantity * line.quantity);
            if (total > 0) takes.push({ lineId: line.id, itemId, quantity: total });
        }
    }
    return takes;
}

/** Takes added up per item. */
export function totalsByItem(takes: ReadonlyArray<{ readonly itemId: string; readonly quantity: number }>): Map<string, number> {
    const out = new Map<string, number>();
    for (const t of takes) out.set(t.itemId, roundQuantity((out.get(t.itemId) ?? 0) + t.quantity));
    return out;
}

/**
 * Whether a change of on-hand crosses the threshold: "down" when it reaches it
 * (or below) and the managers were not told yet, "up" when it is back above
 * (or the threshold was taken away), null otherwise. `told` is whether the
 * alert of the current crossing was already raised.
 */
export function crossing(after: number, low: number | null, told: boolean): "down" | "up" | null {
    if (low === null) return told ? "up" : null;
    if (after <= low) return told ? null : "down";
    return told ? "up" : null;
}

/** A small tolerance for quantities summed in floating point. */
const EPSILON = 0.0005;

/** Whether one more can be made from what is on hand. Nothing needed: always. */
export function canMake(needs: ReadonlyArray<{ readonly itemId: string; readonly quantity: number }>, onHand: ReadonlyMap<string, number>): boolean {
    return needs.every((n) => (onHand.get(n.itemId) ?? 0) + EPSILON >= n.quantity);
}

/**
 * Which products to sell out (hold) and which to put back (lift): a product
 * that cannot be made is held unless it already is; a held one that can be
 * made again is lifted. Products not held by stock are never lifted, so a dish
 * a person sold out stays sold out.
 */
export function holdChanges(
    products: ReadonlyArray<{ readonly productId: string; readonly needs: ReadonlyArray<{ readonly itemId: string; readonly quantity: number }> }>,
    onHand: ReadonlyMap<string, number>,
    held: ReadonlySet<string>
): { hold: string[]; lift: string[] } {
    const hold: string[] = [];
    const lift: string[] = [];
    for (const p of products) {
        if (p.needs.length === 0) continue;
        const ok = canMake(p.needs, onHand);
        if (!ok && !held.has(p.productId)) hold.push(p.productId);
        if (ok && held.has(p.productId)) lift.push(p.productId);
    }
    return { hold, lift };
}

/** What one product needs per unit sold, from its own recipe or its resale item. */
export function needsOf(productId: string, recipes: readonly RecipeRow[], resale: readonly ResaleLink[]): Array<{ itemId: string; quantity: number }> {
    const own = recipes.filter((r) => r.productId === productId && r.optionId === "");
    if (own.length > 0) return own.map((r) => ({ itemId: r.itemId, quantity: r.quantity }));
    const link = resale.find((r) => r.productId === productId);
    return link ? [{ itemId: link.itemId, quantity: unitFactor(link.unit) }] : [];
}

export interface CountedLine {
    readonly itemId: string;
    /** Null: not counted, left as it was. */
    readonly counted: number | null;
    /** What the stock says now. */
    readonly expected: number;
    readonly unit: StockUnit;
    readonly cost: number;
}

export interface Variance {
    readonly itemId: string;
    /** counted - expected, base units. */
    readonly variance: number;
    /** Its cost in cents (negative: missing). */
    readonly value: number;
}

/** What a count found against the stock: per counted item, and the total cost. */
export function countVariance(lines: readonly CountedLine[]): { lines: Variance[]; value: number; counted: number } {
    const out: Variance[] = [];
    for (const line of lines) {
        if (line.counted === null) continue;
        const variance = roundQuantity(line.counted - line.expected);
        out.push({ itemId: line.itemId, variance, value: Math.round(costOf(variance, line.unit, line.cost)) });
    }
    return { lines: out, value: out.reduce((s, l) => s + l.value, 0), counted: out.length };
}

/**
 * The cost after a delivery, weighted by quantity: what is on hand at the old
 * cost plus what arrived at its price. `onHand` and `received` are base units,
 * costs are cents per one of the item's unit.
 */
export function averageCost(onHand: number, cost: number, received: number, unitCost: number): number {
    if (received <= 0) return cost;
    if (onHand <= 0) return unitCost;
    return Math.round((onHand * cost + received * unitCost) / (onHand + received));
}

export const PURCHASE_STATUSES = ["draft", "sent", "partial", "received", "canceled"] as const;
export type PurchaseStatus = (typeof PURCHASE_STATUSES)[number];

/** A purchase order's status after receiving: all of it, some of it, or as it was. */
export function receivedStatus(lines: ReadonlyArray<{ readonly quantity: number; readonly received: number }>, before: PurchaseStatus): PurchaseStatus {
    if (lines.length > 0 && lines.every((l) => l.received + EPSILON >= l.quantity)) return "received";
    if (lines.some((l) => l.received > 0)) return "partial";
    return before;
}

export interface LevelForOrder {
    readonly itemId: string;
    readonly supplierId: string | null;
    readonly onHand: number;
    readonly low: number | null;
    readonly par: number | null;
    readonly unit: StockUnit;
    readonly cost: number;
}

export interface Suggestion {
    readonly itemId: string;
    /** Base units, whole units of the item's unit. */
    readonly quantity: number;
    readonly unitCost: number;
}

/**
 * What to order: every item at or under its threshold, up to its par level
 * (twice the threshold when it has none), rounded up to whole units of what it
 * is bought in, grouped by its supplier ("" for none).
 */
export function suggestPurchase(levels: readonly LevelForOrder[]): Map<string, Suggestion[]> {
    const out = new Map<string, Suggestion[]>();
    for (const level of levels) {
        if (level.low === null || level.onHand > level.low + EPSILON) continue;
        const target = level.par ?? level.low * 2;
        const need = target - level.onHand;
        if (need <= EPSILON) continue;
        const factor = unitFactor(level.unit);
        const quantity = roundQuantity(Math.ceil(need / factor - EPSILON) * factor);
        if (quantity <= 0) continue;
        const key = level.supplierId ?? "";
        out.set(key, [...(out.get(key) ?? []), { itemId: level.itemId, quantity, unitCost: level.cost }]);
    }
    return out;
}

/** The value in cents of a quantity of an item at its cost. */
export function stockValue(base: number, unit: StockUnit, cost: number): number {
    return Math.round(costOf(base, unit, cost));
}
