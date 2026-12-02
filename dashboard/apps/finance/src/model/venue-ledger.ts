/**
 * The `venue-ledger/1` contract as Finance reads it, and the figures drawn from
 * it. Another app provides the feed (Finance's manifest only says it consumes
 * the contract); every answer is checked here before anything is stored, so a
 * provider sending something else is refused, not half-booked. Money is
 * integer cents in the venue's currency. Pure and client-safe.
 */

import { z } from "zod";

export const VENUE_LEDGER = "venue-ledger/1";

const cents = z.number().int().min(-1e15).max(1e15);
const count = z.number().int().min(0).max(1e9);
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const text = (max: number) => z.string().max(max);

export const venuesAnswer = z.object({
    venues: z.array(z.object({ id: text(64).min(1), name: text(200), currency: z.string().regex(/^[A-Z]{3}$/), taxId: text(40).default(""), businessName: text(200).default("") })).max(500)
});
export type LedgerVenue = z.infer<typeof venuesAnswer>["venues"][number];

export const monthAnswer = z.object({
    venue: z.object({ id: text(64), name: text(200), currency: z.string().regex(/^[A-Z]{3}$/) }),
    month: z.string().regex(/^\d{4}-\d{2}$/),
    complete: z.boolean(),
    totals: z.object({ gross: cents, sales: cents, discounts: cents, tips: cents, refunds: cents, orders: count, covers: count }),
    days: z.array(z.object({ day, sales: cents, orders: count, covers: count })).max(62),
    categories: z.array(z.object({ name: text(200), gross: cents, quantity: z.number().finite() })).max(500),
    closings: z.array(z.object({ id: text(64), zNumber: z.number().int().nullable(), closedAt: z.string().nullable(), counted: cents, expected: cents })).max(1000),
    purchases: z
        .array(
            z.object({
                id: text(64).min(1),
                number: z.number().int(),
                receivedAt: z.string().nullable(),
                supplier: z.object({ id: text(64), name: text(200), taxId: text(40) }),
                lines: z.array(z.object({ id: text(64).min(1), name: text(300), category: text(120), code: text(64), unit: text(24), quantity: z.number().finite().min(0), unitCost: cents })).max(500)
            })
        )
        .max(2000),
    purchasesCapped: z.boolean().default(false)
});
export type MonthAnswer = z.infer<typeof monthAnswer>;

/** The calendar months from `from` to `to`, both "YYYY-MM", oldest first. */
export function monthsBetween(from: string, to: string): string[] {
    const out: string[] = [];
    let [year, month] = from.split("-").map(Number) as [number, number];
    const [lastYear, lastMonth] = to.split("-").map(Number) as [number, number];
    while (year < lastYear || (year === lastYear && month <= lastMonth)) {
        out.push(`${year}-${String(month).padStart(2, "0")}`);
        month += 1;
        if (month > 12) {
            month = 1;
            year += 1;
        }
        if (out.length > 240) break;
    }
    return out;
}

/** How many months a first link reads back, the running one included. */
export const BACKFILL_MONTHS = 13;

/** The months one sync reads: from the one after the last complete month (or the backfill start) to `current`. */
export function monthsToSync(syncedThrough: string, current: string): string[] {
    const all = monthsBetween(shiftMonth(current, -(BACKFILL_MONTHS - 1)), current);
    return syncedThrough ? all.filter((month) => month > syncedThrough) : all;
}

export function shiftMonth(month: string, by: number): string {
    const [year, number] = month.split("-").map(Number) as [number, number];
    const index = year * 12 + (number - 1) + by;
    return `${Math.floor(index / 12)}-${String((index % 12) + 1).padStart(2, "0")}`;
}

/** A purchase line's cost in cents: received quantity times the agreed unit cost. */
export function lineCents(line: { readonly quantity: number; readonly unitCost: number }): number {
    return Math.max(0, Math.round(line.quantity * line.unitCost));
}

/** What a month's purchases cost, per supplier (by tax id, else by name), largest first. */
export function purchasesBySupplier(purchases: MonthAnswer["purchases"]): { name: string; taxId: string; cents: number }[] {
    const totals = new Map<string, { name: string; taxId: string; cents: number }>();
    for (const order of purchases) {
        const key = order.supplier.taxId || order.supplier.name.toLowerCase();
        const entry = totals.get(key) ?? { name: order.supplier.name, taxId: order.supplier.taxId, cents: 0 };
        entry.cents += order.lines.reduce((sum, line) => sum + lineCents(line), 0);
        totals.set(key, entry);
    }
    return [...totals.values()].sort((a, b) => b.cents - a.cents);
}

export interface StoredMonth {
    readonly month: string;
    readonly salesCents: number;
    readonly purchasesCents: number;
    readonly tipsCents: number;
    readonly refundsCents: number;
    readonly discountsCents: number;
    readonly orders: number;
    readonly covers: number;
    readonly categories: readonly { name: string; cents: number }[];
    readonly suppliers: readonly { name: string; cents: number }[];
}

export interface VenueMetrics {
    readonly salesCents: number;
    readonly purchasesCents: number;
    /** Purchases over sales, in basis points; null with no sales. */
    readonly foodCostBps: number | null;
    /** Sales less purchases. */
    readonly marginCents: number;
    readonly tipsCents: number;
    readonly refundsCents: number;
    readonly discountsCents: number;
    readonly orders: number;
    readonly covers: number;
    /** Sales over orders, in cents; 0 with no orders. */
    readonly averageTicketCents: number;
    readonly categories: readonly { name: string; cents: number }[];
    readonly suppliers: readonly { name: string; cents: number }[];
}

function merge(lists: readonly (readonly { name: string; cents: number }[])[]): { name: string; cents: number }[] {
    const totals = new Map<string, number>();
    for (const list of lists) for (const one of list) totals.set(one.name, (totals.get(one.name) ?? 0) + one.cents);
    return [...totals.entries()].map(([name, value]) => ({ name, cents: value })).sort((a, b) => b.cents - a.cents);
}

/** The figures for a run of months, summed. */
export function venueMetrics(months: readonly StoredMonth[]): VenueMetrics {
    const sum = (pick: (month: StoredMonth) => number) => months.reduce((total, month) => total + pick(month), 0);
    const salesCents = sum((month) => month.salesCents);
    const purchasesCents = sum((month) => month.purchasesCents);
    const orders = sum((month) => month.orders);
    return {
        salesCents,
        purchasesCents,
        foodCostBps: salesCents > 0 ? Math.round((purchasesCents * 10_000) / salesCents) : null,
        marginCents: salesCents - purchasesCents,
        tipsCents: sum((month) => month.tipsCents),
        refundsCents: sum((month) => month.refundsCents),
        discountsCents: sum((month) => month.discountsCents),
        orders,
        covers: sum((month) => month.covers),
        averageTicketCents: orders > 0 ? Math.round(salesCents / orders) : 0,
        categories: merge(months.map((month) => month.categories)),
        suppliers: merge(months.map((month) => month.suppliers))
    };
}
