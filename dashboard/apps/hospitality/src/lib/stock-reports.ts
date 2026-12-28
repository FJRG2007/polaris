/**
 * The stock report of one venue for a range of its business days (the same
 * ranges as the sales report): stock value now, consumption, waste, purchases
 * and the counts' variance against the theoretical stock, each per item, read
 * from the ledger grouped in the database.
 *
 * Server-only.
 */

import { type Prisma } from "@polaris/db";
import { prisma as unscoped } from "@polaris/db";
import { prisma } from "./catalog-owner";
import { HospitalityRefusal } from "./outcome";
import { reportVenue } from "./reports";
import { resolveRange, type ReportInput } from "../model/report-ranges";
import { readUnit, roundQuantity } from "../model/stock-units";
import { stockValue } from "../model/stock";
import type { StockReport, StockReportRow } from "../model/stock-report";

/** The most rows one section lists; the rest are in the totals. */
const ROWS = 2000;

export async function readStockReport(input: ReportInput, now: Date = new Date(), shelf: Prisma.HospitalityVenueWhereInput = {}): Promise<StockReport | null> {
    const venue = await reportVenue(input.venueId, input.zone, shelf);
    if (!venue) {
        if (input.venueId) throw new HospitalityRefusal("orders.gone");
        return null;
    }
    const range = resolveRange(input, venue.zone, now, venue.dayEndsAt);
    const at = { gte: range.start, lt: range.end };
    const group = (kind: string) =>
        prisma.hospitalityStockMovement.groupBy({ by: ["itemId"], where: { venueId: venue.id, kind, at }, _sum: { quantity: true, value: true }, orderBy: { _sum: { value: "asc" } }, take: ROWS });
    const [levels, sales, waste, purchases, counts] = await Promise.all([
        prisma.hospitalityStockLevel.findMany({ where: { venueId: venue.id, onHand: { not: 0 } }, select: { itemId: true, onHand: true }, take: ROWS }),
        group("sale"),
        prisma.hospitalityStockMovement.groupBy({ by: ["itemId", "reason"], where: { venueId: venue.id, kind: "waste", at }, _sum: { quantity: true, value: true }, orderBy: { _sum: { value: "asc" } }, take: ROWS }),
        group("purchase"),
        group("count")
    ]);
    const ids = new Set([...levels, ...sales, ...waste, ...purchases, ...counts].map((r) => r.itemId));
    const items = await unscoped.hospitalityStockItem.findMany({ where: { id: { in: [...ids] } }, select: { id: true, name: true, unit: true, cost: true, archivedAt: true } });
    const item = new Map(items.map((i) => [i.id, i]));
    const row = (itemId: string, quantity: number, value: number): StockReportRow[] => {
        const it = item.get(itemId);
        return it ? [{ itemId, name: it.name, unit: readUnit(it.unit), quantity: roundQuantity(quantity), value }] : [];
    };
    const byName = (a: StockReportRow, b: StockReportRow) => a.name.localeCompare(b.name);
    // Sales and waste are stored as what left (negative): the report shows them as positive amounts.
    const out = (list: typeof sales) => list.flatMap((r) => row(r.itemId, -(r._sum.quantity ?? 0), -(r._sum.value ?? 0))).sort((a, b) => b.value - a.value);
    const onHand = levels.flatMap((l) => {
        const it = item.get(l.itemId);
        return it && !it.archivedAt ? row(l.itemId, l.onHand, Math.max(0, stockValue(l.onHand, readUnit(it.unit), it.cost))) : [];
    }).sort(byName);
    const consumption = out(sales);
    const wasted = waste.flatMap((r) => row(r.itemId, -(r._sum.quantity ?? 0), -(r._sum.value ?? 0)).map((x) => ({ ...x, reason: r.reason }))).sort((a, b) => b.value - a.value);
    const received = purchases.flatMap((r) => row(r.itemId, r._sum.quantity ?? 0, r._sum.value ?? 0)).sort((a, b) => b.value - a.value);
    const variance = counts.flatMap((r) => row(r.itemId, r._sum.quantity ?? 0, r._sum.value ?? 0)).sort((a, b) => a.value - b.value);
    const sum = (list: ReadonlyArray<{ value: number }>) => list.reduce((s, r) => s + r.value, 0);
    return {
        venue: { id: venue.id, name: venue.name, currency: venue.currency },
        range: { from: range.from, to: range.to },
        stockValue: sum(onHand),
        items: onHand,
        consumption,
        waste: wasted,
        purchases: received,
        variance,
        totals: { consumption: sum(consumption), waste: sum(wasted), purchases: sum(received), variance: sum(variance) }
    };
}
