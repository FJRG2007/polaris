/**
 * The sales report across every venue a manager runs: each venue's own report
 * (its own zone and its own business day, so a bar that closes at 03:00 and a
 * café that closes at 18:00 each count their night where it belongs), then
 * those reports added up - but only within one currency. Euros and pounds are
 * never summed: venues are grouped by currency, and each group has its own
 * totals. A per-venue table sits beside them.
 *
 * Merging is by what each row means: an hour of the day with the same hour
 * (each venue's own wall clock), a business day with the same date, a product
 * with the same product of the shared menu, a category, a payment method, a
 * reason. Waiters, tables and areas stay per venue - "Mesa 4" and "Ana" at two
 * venues are two different tables and maybe two different people - and are
 * named with their venue.
 *
 * Pure, in integer cents.
 */

import { totalsOf, type AdjustmentRow, type Bucket, type MethodRow, type ProductRow, type RefundRow, type SalesReport, type TipShareRow, type VoidRow } from "./report-shape";

/** The most venues one report across venues reads; the rest are left out and the screen says so. */
export const ALL_VENUES_CAP = 50;

/** One venue's line in the table beside the totals. */
export interface VenueLine {
    readonly id: string;
    readonly name: string;
    readonly currency: string;
    readonly zone: string;
    readonly dayEndsAt: number;
    /** Its own first and last business day of the period. */
    readonly from: string;
    readonly to: string;
    readonly orders: number;
    readonly covers: number;
    readonly sales: number;
    readonly net: number;
    readonly tips: number;
    readonly averageCheck: number;
    readonly previousSales: number;
}

/** The venues that sell in one currency, added up. */
export interface CurrencyGroup {
    readonly currency: string;
    readonly venueIds: readonly string[];
    readonly report: SalesReport;
}

export interface AllVenuesReport {
    readonly venues: readonly VenueLine[];
    /** One per currency, the largest sales first. */
    readonly currencies: readonly CurrencyGroup[];
    /** More than one currency: nothing is added up across them. */
    readonly mixed: boolean;
    /** Venues left out past ALL_VENUES_CAP. */
    readonly left: number;
    /** Every venue's own report, for the export (one venue column). */
    readonly reports: readonly SalesReport[];
}

/** Sums rows that mean the same thing (same `key`), keeping the first row's names. */
function mergeBy<T>(lists: ReadonlyArray<readonly T[]>, key: (row: T) => string, add: (a: T, b: T) => T): T[] {
    const all = new Map<string, T>();
    for (const list of lists) {
        for (const row of list) {
            const k = key(row);
            const before = all.get(k);
            all.set(k, before === undefined ? row : add(before, row));
        }
    }
    return [...all.values()];
}

const earliest = (a: string, b: string) => (a <= b ? a : b);
const latest = (a: string, b: string) => (a >= b ? a : b);

/**
 * Reports of venues that share one currency, added up into one. The range is
 * from the earliest venue's first day to the latest's last (two zones can be
 * on different dates at the same instant); it is still running while any of
 * them is.
 */
export function mergeReports(reports: readonly SalesReport[], currency: string): SalesReport {
    const first = reports[0];
    if (!first) throw new RangeError("no report to merge");
    const own = (r: SalesReport, rows: readonly Bucket[]) => rows.map((row) => ({ ...row, key: `${r.venue.id}:${row.key ?? ""}`, venue: r.venue.name }));
    const sum = (pick: (r: SalesReport) => number) => reports.reduce((acc, r) => acc + pick(r), 0);
    const t = (r: SalesReport) => r.totals;
    const orders = sum((r) => t(r).orders);
    const covers = sum((r) => t(r).covers);
    const sales = sum((r) => t(r).sales);
    const refunded = sum((r) => t(r).refunded);
    const sameZone = reports.every((r) => r.range.zone === first.range.zone);
    const range = reports.reduce(
        (acc, r) => ({
            ...acc,
            from: earliest(acc.from, r.range.from),
            to: latest(acc.to, r.range.to),
            start: earliest(acc.start, r.range.start),
            end: latest(acc.end, r.range.end),
            partial: acc.partial || r.range.partial,
            previous: {
                from: earliest(acc.previous.from, r.range.previous.from),
                to: latest(acc.previous.to, r.range.previous.to),
                start: earliest(acc.previous.start, r.range.previous.start),
                end: latest(acc.previous.end, r.range.previous.end)
            }
        }),
        { ...first.range, zone: sameZone ? first.range.zone : "" } as SalesReport["range"]
    );
    const hours = new Map<number, { orders: number; sales: number }>();
    for (const r of reports) {
        for (const h of r.hours) {
            const row = hours.get(h.hour) ?? { orders: 0, sales: 0 };
            hours.set(h.hour, { orders: row.orders + h.orders, sales: row.sales + h.sales });
        }
    }
    const days = mergeBy(reports.map((r) => r.days), (d) => d.day, (a, b) => ({ day: a.day, orders: a.orders + b.orders, covers: a.covers + b.covers, sales: a.sales + b.sales }))
        .sort((a, b) => a.day.localeCompare(b.day));
    const bySales = (a: Bucket, b: Bucket) => b.sales - a.sales || a.name.localeCompare(b.name);
    return {
        venue: { id: "", name: "", currency },
        range,
        totals: {
            ...totalsOf(orders, covers, sales, refunded),
            gross: sum((r) => t(r).gross),
            discounts: sum((r) => t(r).discounts),
            comps: sum((r) => t(r).comps),
            promotions: sum((r) => t(r).promotions ?? 0),
            surcharges: sum((r) => t(r).surcharges ?? 0),
            service: sum((r) => t(r).service ?? 0),
            tips: sum((r) => t(r).tips),
            tipsCash: sum((r) => t(r).tipsCash ?? 0),
            tipsCard: sum((r) => t(r).tipsCard ?? 0),
            refunds: sum((r) => t(r).refunds),
            reopened: sum((r) => t(r).reopened),
            walkouts: { count: sum((r) => t(r).walkouts.count), lost: sum((r) => t(r).walkouts.lost) },
            voids: { count: sum((r) => t(r).voids.count), amount: sum((r) => t(r).voids.amount) },
            remakes: { count: sum((r) => t(r).remakes.count), quantity: sum((r) => t(r).remakes.quantity) }
        },
        previous: totalsOf(sum((r) => r.previous.orders), sum((r) => r.previous.covers), sum((r) => r.previous.sales), sum((r) => r.previous.refunded)),
        // The first venue's order of the day: each hour is every venue's own wall clock at that hour.
        hours: first.hours.map((h) => ({ hour: h.hour, ...(hours.get(h.hour) ?? { orders: 0, sales: 0 }) })),
        days,
        products: mergeBy<ProductRow>(reports.map((r) => r.products), (p) => p.productId ?? `#${p.name}`, (a, b) => ({ ...a, quantity: a.quantity + b.quantity, gross: a.gross + b.gross }))
            .sort((a, b) => b.gross - a.gross || b.quantity - a.quantity || a.name.localeCompare(b.name)),
        categories: mergeBy(reports.map((r) => r.categories), (c) => c.id ?? "", (a, b) => ({ ...a, quantity: a.quantity + b.quantity, gross: a.gross + b.gross }))
            .sort((a, b) => b.gross - a.gross || (a.name ?? "").localeCompare(b.name ?? "")),
        waiters: reports.flatMap((r) => own(r, r.waiters)).sort(bySales),
        tables: reports.flatMap((r) => own(r, r.tables)).sort(bySales),
        areas: reports.flatMap((r) => own(r, r.areas)).sort(bySales),
        methods: mergeBy<MethodRow>(reports.map((r) => r.methods), (m) => m.method, (a, b) => ({ method: a.method, count: a.count + b.count, amount: a.amount + b.amount, tips: a.tips + b.tips }))
            .sort((a, b) => b.amount - a.amount),
        adjustments: mergeBy<AdjustmentRow>(reports.map((r) => r.adjustments), (a) => `${a.kind}\u0000${a.reason}\u0000${a.by}`, (a, b) => ({ ...a, count: a.count + b.count, amount: a.amount + b.amount }))
            .sort((a, b) => b.amount - a.amount),
        voids: mergeBy<VoidRow>(reports.map((r) => r.voids), (v) => `${v.reason}\u0000${v.by}`, (a, b) => ({ ...a, count: a.count + b.count, quantity: a.quantity + b.quantity, amount: a.amount + b.amount }))
            .sort((a, b) => b.amount - a.amount),
        refunds: mergeBy<RefundRow>(reports.map((r) => r.refunds), (x) => `${x.kind}\u0000${x.method}\u0000${x.reason}`, (a, b) => ({ ...a, count: a.count + b.count, amount: a.amount + b.amount }))
            .sort((a, b) => b.amount - a.amount),
        // A person's share stays with the venue that gave it.
        tipShares: reports
            .flatMap((r) => (r.tipShares ?? []).map((x): TipShareRow => ({ ...x, name: `${x.name} - ${r.venue.name}` })))
            .sort((a, b) => b.amount - a.amount || a.name.localeCompare(b.name))
    };
}

/** A venue's own line: its totals in its own currency. */
export function venueLine(r: SalesReport, venue: { zone: string; dayEndsAt: number }): VenueLine {
    return {
        id: r.venue.id,
        name: r.venue.name,
        currency: r.venue.currency,
        zone: venue.zone,
        dayEndsAt: venue.dayEndsAt,
        from: r.range.from,
        to: r.range.to,
        orders: r.totals.orders,
        covers: r.totals.covers,
        sales: r.totals.sales,
        net: r.totals.net,
        tips: r.totals.tips,
        averageCheck: r.totals.averageCheck,
        previousSales: r.previous.sales
    };
}

/**
 * Every venue's report, put together: grouped by currency (never summed across
 * two), each group added up, and one line per venue in the order they came.
 */
export function allVenues(reports: readonly SalesReport[], left = 0): AllVenuesReport {
    const byCurrency = new Map<string, SalesReport[]>();
    for (const r of reports) {
        const code = r.venue.currency.toUpperCase();
        byCurrency.set(code, [...(byCurrency.get(code) ?? []), r]);
    }
    const currencies = [...byCurrency.entries()]
        .map(([currency, list]) => ({ currency, venueIds: list.map((r) => r.venue.id), report: mergeReports(list, currency) }))
        .sort((a, b) => b.report.totals.sales - a.report.totals.sales || a.currency.localeCompare(b.currency));
    return {
        venues: reports.map((r) => venueLine(r, r.range)),
        currencies,
        mixed: currencies.length > 1,
        left: Math.max(0, left),
        reports
    };
}
