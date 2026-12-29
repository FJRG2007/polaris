/**
 * The `venue-ledger/1` feed this app's manifest provides (`feeds.provides`):
 * what an accounting app needs of a venue, by month - its sales per day and
 * per category, tips, discounts and refunds, its Z closings, and the
 * purchases received from suppliers, line by line. Hospitality does not know
 * who reads it; the host only lets an app that declared the contract read it,
 * for a person holding `hospitality.manage`. Read-only, and every figure is in
 * the venue's currency, in cents.
 *
 * Server-only.
 */

import { prisma, inVenueCatalog } from "./catalog-owner";
import { reportVenue, salesReport } from "./reports";
import type { AppHostTypes } from "@polaris/app-host";
import { shelfForUser, venueIsOnShelf, venueShelfWhere, type VenueShelf } from "./shelf";

type AppFeedHandler = AppHostTypes["AppFeedHandler"];

const MONTH = /^\d{4}-(0[1-9]|1[0-2])$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** The most purchases one month's answer carries; a venue past it is told so (`purchasesCapped`). */
const PURCHASES_CAP = 2000;

function lastDay(month: string): string {
    const [year, number] = month.split("-").map(Number) as [number, number];
    return new Date(Date.UTC(year, number, 0)).toISOString().slice(0, 10);
}

async function venues(shelf: VenueShelf) {
    const rows = await prisma.hospitalityVenue.findMany({
        where: venueShelfWhere(shelf),
        orderBy: [{ position: "asc" }, { createdAt: "asc" }],
        select: { id: true, name: true, currency: true, taxId: true, businessName: true },
        take: 200
    });
    return { venues: rows };
}

async function month(shelf: VenueShelf, venueId: string, period: string, now: Date) {
    // Another organization's venue reads as gone; one with no organization stays.
    if (!(await venueIsOnShelf(shelf, venueId))) return { refused: "That venue no longer exists in Hospitality." };
    const venue = await reportVenue(venueId);
    if (!venue) return { refused: "That venue no longer exists in Hospitality." };
    const report = await salesReport(venue, { preset: "custom", from: `${period}-01`, to: lastDay(period) }, now);
    const start = new Date(report.range.start);
    const end = new Date(report.range.end);
    const [closings, orders] = await Promise.all([
        prisma.hospitalityShift.findMany({
            where: { venueId, closedAt: { gte: start, lt: end }, zNumber: { not: null } },
            orderBy: { closedAt: "asc" },
            select: { id: true, zNumber: true, closedAt: true, counted: true, expected: true },
            take: 400
        }),
        prisma.hospitalityPurchaseOrder.findMany({
            where: { venueId, status: "received", receivedAt: { gte: start, lt: end } },
            orderBy: { receivedAt: "asc" },
            select: { id: true, number: true, supplierId: true, receivedAt: true, lines: { select: { id: true, itemId: true, received: true, unitCost: true } } },
            take: PURCHASES_CAP + 1
        })
    ]);
    const shown = orders.slice(0, PURCHASES_CAP);
    const [suppliers, items] = await Promise.all([
        inVenueCatalog(venueId, () => prisma.hospitalitySupplier.findMany({ where: { id: { in: [...new Set(shown.map((order) => order.supplierId))] } }, select: { id: true, name: true, taxId: true } })),
        inVenueCatalog(venueId, () => prisma.hospitalityStockItem.findMany({
            where: { id: { in: [...new Set(shown.flatMap((order) => order.lines.map((line) => line.itemId)))] } },
            select: { id: true, name: true, unit: true, category: true, sku: true }
        }))
    ]);
    const supplierOf = new Map(suppliers.map((one) => [one.id, one]));
    const itemOf = new Map(items.map((one) => [one.id, one]));
    return {
        output: {
            venue: { id: venue.id, name: venue.name, currency: venue.currency },
            month: period,
            from: report.range.from,
            to: report.range.to,
            // A month still running is read again until it is over.
            complete: !report.range.partial,
            totals: { gross: report.totals.gross, sales: report.totals.sales, discounts: report.totals.discounts, tips: report.totals.tips, refunds: report.totals.refunds, orders: report.totals.orders, covers: report.totals.covers },
            days: report.days.map((day) => ({ day: day.day, sales: day.sales, orders: day.orders, covers: day.covers })),
            categories: report.categories.map((category) => ({ name: category.name ?? "", gross: category.gross, quantity: category.quantity })),
            closings: closings.map((shift) => ({ id: shift.id, zNumber: shift.zNumber, closedAt: shift.closedAt?.toISOString() ?? null, counted: shift.counted ?? 0, expected: shift.expected ?? 0 })),
            purchases: shown.map((order) => {
                const supplier = supplierOf.get(order.supplierId);
                return {
                    id: order.id,
                    number: order.number,
                    receivedAt: order.receivedAt?.toISOString() ?? null,
                    supplier: { id: order.supplierId, name: supplier?.name ?? "", taxId: supplier?.taxId ?? "" },
                    lines: order.lines
                        .filter((line) => line.received > 0)
                        .map((line) => {
                            const item = itemOf.get(line.itemId);
                            return { id: line.id, name: item?.name ?? "", category: item?.category ?? "", code: item?.sku ?? "", unit: item?.unit ?? "unit", quantity: line.received, unitCost: line.unitCost };
                        })
                };
            }),
            purchasesCapped: orders.length > PURCHASES_CAP
        }
    };
}

/** `{ op: "venues" }` or `{ op: "month", venueId, month: "YYYY-MM" }`. */
const venueLedger: AppFeedHandler = async (input, context) => {
    // A feed read carries no open workspace: the reader's personal shelf.
    const shelf = await shelfForUser(context.userId);
    if (input.op === "venues") return { output: await venues(shelf) };
    if (input.op === "month") {
        const venueId = typeof input.venueId === "string" ? input.venueId : "";
        const period = typeof input.month === "string" ? input.month : "";
        if (!UUID.test(venueId) || !MONTH.test(period)) return { refused: "Ask for a venue and a month written YYYY-MM." };
        return month(shelf, venueId, period, new Date());
    }
    return { refused: "Ask for venues or for one venue's month." };
};

export const hospitalityFeeds: Readonly<Record<string, AppFeedHandler>> = {
    "venue-ledger/1": venueLedger
};
