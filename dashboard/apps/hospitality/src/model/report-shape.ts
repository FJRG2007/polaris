/**
 * A sales report as the screen, the export and the assistant read it, put
 * together from the grouped rows the database answers (lib/reports.ts). Every
 * sum is the database's; this only names them, fills the hours and days that
 * had no sales with zeros, and works out the averages.
 *
 * What adds up: `gross - discounts - comps - promotions + surcharges + service`
 * is what the checks charged before any tax added on top, `sales` is what the paid checks totaled, and `net` is
 * `sales` less the money given back in the period (refunds and reopened
 * checks, which are charged again as a new check).
 *
 * Pure, in integer cents.
 */

import { daysOf, type ReportRange } from "./report-ranges";
import { cashAndCard } from "./tip-pool";

/** One grouped row of paid checks: the total, or one hour, day, waiter, table or area. */
export interface OrderGroupRow {
    readonly dim: "total" | "hour" | "day" | "waiter" | "table" | "area" | "channel";
    readonly key: string | null;
    readonly name: string | null;
    readonly orders: number;
    readonly sales: number;
    readonly covers: number;
}

export interface ProductRow {
    readonly productId: string | null;
    readonly name: string;
    readonly categoryId: string | null;
    readonly category: string | null;
    readonly quantity: number;
    readonly gross: number;
}

/** Taken off (comp, discount, promotion) or added on top (surcharge, service). */
export const ADJUSTMENT_KINDS = ["comp", "discount", "promotion", "surcharge", "service"] as const;

export interface AdjustmentRow {
    readonly kind: (typeof ADJUSTMENT_KINDS)[number];
    readonly reason: string;
    readonly by: string;
    readonly count: number;
    readonly amount: number;
}

export interface VoidRow {
    readonly reason: string;
    readonly by: string;
    readonly count: number;
    readonly quantity: number;
    readonly amount: number;
}

export interface MethodRow {
    readonly method: string;
    readonly count: number;
    readonly amount: number;
    readonly tips: number;
}

export interface RefundRow {
    readonly kind: string;
    readonly method: string;
    readonly reason: string;
    readonly count: number;
    readonly amount: number;
}

/** What one person took home of the shifts closed in the period, as each Z shared it. */
export interface TipShareRow {
    readonly name: string;
    readonly amount: number;
    /** How many of the period's Z gave them a share. */
    readonly shifts: number;
}

export interface ReportRows {
    readonly orders: readonly OrderGroupRow[];
    readonly products: readonly ProductRow[];
    readonly adjustments: readonly AdjustmentRow[];
    readonly voids: readonly VoidRow[];
    readonly methods: readonly MethodRow[];
    readonly refunds: readonly RefundRow[];
    readonly walkouts: { readonly count: number; readonly lost: number };
    readonly remakes: { readonly count: number; readonly quantity: number };
    readonly previous: { readonly orders: number; readonly sales: number; readonly covers: number; readonly refunded: number };
    /** Missing from rows read before the tips were split at close. */
    readonly tipShares?: readonly TipShareRow[];
}

export interface Bucket {
    readonly key: string | null;
    readonly name: string;
    /** The venue it belongs to, in a report across venues (a "Mesa 4" in each). */
    readonly venue?: string;
    readonly orders: number;
    readonly covers: number;
    readonly sales: number;
}

export interface Totals {
    readonly orders: number;
    readonly covers: number;
    readonly sales: number;
    readonly refunded: number;
    readonly net: number;
    /** Sales over checks, rounded to the cent; 0 with no checks. */
    readonly averageCheck: number;
    /** Sales over covers; 0 when no covers were taken. */
    readonly perCover: number;
}

export interface SalesReport {
    readonly venue: { readonly id: string; readonly name: string; readonly currency: string };
    readonly range: {
        readonly preset: ReportRange["preset"];
        readonly zone: string;
        /** When each day ends, in minutes after midnight (a night's sales count for the day before until then). */
        readonly dayEndsAt: number;
        readonly from: string;
        readonly to: string;
        readonly start: string;
        readonly end: string;
        readonly partial: boolean;
        readonly compare: ReportRange["compare"];
        readonly previous: { readonly from: string; readonly to: string; readonly start: string; readonly end: string };
    };
    readonly totals: Totals & {
        readonly gross: number;
        readonly discounts: number;
        readonly comps: number;
        /** What offers took off. */
        readonly promotions: number;
        /** Area surcharges added to the lines. */
        readonly surcharges: number;
        /** The service charge added to the checks. */
        readonly service: number;
        readonly tips: number;
        /** Tips paid in cash, and every other way (card, Bizum...). Missing on a cached copy. */
        readonly tipsCash?: number;
        readonly tipsCard?: number;
        readonly refunds: number;
        readonly reopened: number;
        readonly walkouts: { readonly count: number; readonly lost: number };
        readonly voids: { readonly count: number; readonly amount: number };
        readonly remakes: { readonly count: number; readonly quantity: number };
    };
    readonly previous: Totals;
    /** Every hour of the business day, in the order the day runs: from the hour it starts. */
    readonly hours: ReadonlyArray<{ readonly hour: number; readonly orders: number; readonly sales: number }>;
    readonly days: ReadonlyArray<{ readonly day: string; readonly orders: number; readonly covers: number; readonly sales: number }>;
    readonly products: readonly ProductRow[];
    readonly categories: ReadonlyArray<{ readonly id: string | null; readonly name: string | null; readonly quantity: number; readonly gross: number }>;
    readonly waiters: readonly Bucket[];
    readonly tables: readonly Bucket[];
    readonly areas: readonly Bucket[];
    /** Paid checks per channel: dine-in, takeaway, delivery (the bucket's key; absent on a report from before). */
    readonly channels?: readonly Bucket[];
    readonly methods: readonly MethodRow[];
    readonly adjustments: readonly AdjustmentRow[];
    readonly voids: readonly VoidRow[];
    readonly refunds: readonly RefundRow[];
    /** The tips each person took home from the Z closed in the period. Missing on a cached copy. */
    readonly tipShares?: readonly TipShareRow[];
}

/** Half away from zero, like every other amount the till rounds. */
function ratio(amount: number, count: number): number {
    return count > 0 ? Math.sign(amount) * Math.round(Math.abs(amount) / count) : 0;
}

export function totalsOf(orders: number, covers: number, sales: number, refunded: number): Totals {
    return { orders, covers, sales, refunded, net: sales - refunded, averageCheck: ratio(sales, orders), perCover: ratio(sales, covers) };
}

const bySales = (a: Bucket, b: Bucket) => b.sales - a.sales || a.name.localeCompare(b.name);

export function foldReport(
    rows: ReportRows,
    range: ReportRange,
    venue: SalesReport["venue"]
): SalesReport {
    const of = (dim: OrderGroupRow["dim"]) => rows.orders.filter((row) => row.dim === dim);
    const total = of("total")[0] ?? { orders: 0, sales: 0, covers: 0 };
    const hourly = new Map(of("hour").map((row) => [Number(row.key), row]));
    const daily = new Map(of("day").map((row) => [row.key ?? "", row]));
    const bucket = (row: OrderGroupRow): Bucket => ({ key: row.key, name: row.name ?? "", orders: row.orders, covers: row.covers, sales: row.sales });
    const categories = new Map<string, { id: string | null; name: string | null; quantity: number; gross: number }>();
    for (const product of rows.products) {
        const id = product.categoryId;
        const entry = categories.get(id ?? "") ?? { id, name: product.category, quantity: 0, gross: 0 };
        entry.quantity += product.quantity;
        entry.gross += product.gross;
        categories.set(id ?? "", entry);
    }
    const refunds = rows.refunds.filter((r) => r.kind !== "reopen").reduce((sum, r) => sum + r.amount, 0);
    const reopened = rows.refunds.filter((r) => r.kind === "reopen").reduce((sum, r) => sum + r.amount, 0);
    const sum = <T>(list: readonly T[], pick: (row: T) => number) => list.reduce((acc, row) => acc + pick(row), 0);
    return {
        venue,
        range: {
            preset: range.preset,
            zone: range.zone,
            dayEndsAt: range.dayEndsAt,
            from: range.from,
            to: range.to,
            start: range.start.toISOString(),
            end: range.end.toISOString(),
            partial: range.partial,
            compare: range.compare,
            previous: { from: range.previous.from, to: range.previous.to, start: range.previous.start.toISOString(), end: range.previous.end.toISOString() }
        },
        totals: {
            ...totalsOf(total.orders, total.covers, total.sales, refunds + reopened),
            gross: sum(rows.products, (p) => p.gross),
            discounts: sum(rows.adjustments.filter((a) => a.kind === "discount"), (a) => a.amount),
            comps: sum(rows.adjustments.filter((a) => a.kind === "comp"), (a) => a.amount),
            promotions: sum(rows.adjustments.filter((a) => a.kind === "promotion"), (a) => a.amount),
            surcharges: sum(rows.adjustments.filter((a) => a.kind === "surcharge"), (a) => a.amount),
            service: sum(rows.adjustments.filter((a) => a.kind === "service"), (a) => a.amount),
            tips: sum(rows.methods, (m) => m.tips),
            tipsCash: cashAndCard(rows.methods.map((m) => ({ method: m.method, tip: m.tips }))).cash,
            tipsCard: cashAndCard(rows.methods.map((m) => ({ method: m.method, tip: m.tips }))).card,
            refunds,
            reopened,
            walkouts: rows.walkouts,
            voids: { count: sum(rows.voids, (v) => v.count), amount: sum(rows.voids, (v) => v.amount) },
            remakes: rows.remakes
        },
        previous: totalsOf(rows.previous.orders, rows.previous.covers, rows.previous.sales, rows.previous.refunded),
        hours: Array.from({ length: 24 }, (_, i) => (i + Math.floor(range.dayEndsAt / 60)) % 24).map((hour) => ({ hour, orders: hourly.get(hour)?.orders ?? 0, sales: hourly.get(hour)?.sales ?? 0 })),
        days: daysOf(range).map((day) => ({ day, orders: daily.get(day)?.orders ?? 0, covers: daily.get(day)?.covers ?? 0, sales: daily.get(day)?.sales ?? 0 })),
        products: [...rows.products].sort((a, b) => b.gross - a.gross || b.quantity - a.quantity || a.name.localeCompare(b.name)),
        categories: [...categories.values()].sort((a, b) => b.gross - a.gross || (a.name ?? "").localeCompare(b.name ?? "")),
        waiters: of("waiter").map(bucket).sort(bySales),
        tables: of("table").map(bucket).sort(bySales),
        areas: of("area").map(bucket).sort(bySales),
        channels: of("channel").map(bucket).sort(bySales),
        methods: [...rows.methods].sort((a, b) => b.amount - a.amount),
        adjustments: [...rows.adjustments].sort((a, b) => b.amount - a.amount),
        voids: [...rows.voids].sort((a, b) => b.amount - a.amount),
        refunds: [...rows.refunds].sort((a, b) => b.amount - a.amount),
        tipShares: [...(rows.tipShares ?? [])].sort((a, b) => b.amount - a.amount || a.name.localeCompare(b.name))
    };
}

/** Change against the earlier period in basis points (1000 = +10 %); null when there was nothing to compare with. */
export function changeBp(now: number, before: number): number | null {
    if (before === 0) return null;
    return Math.round(((now - before) * 10_000) / Math.abs(before));
}
