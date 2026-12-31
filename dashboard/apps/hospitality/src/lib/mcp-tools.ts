/**
 * The MCP tools the manifest declares (`mcpTools` in package.json), done. The
 * dashboard has already checked the caller holds the tool's permission and the
 * input against its declared fields; these only read, and answer with the
 * declared output.
 *
 * Server-only.
 */

import { prisma, asCatalogOwner, venueCatalogOwner } from "./catalog-owner";
import { hospitalityT } from "./i18n";
import { hospitalityImportMcpTools } from "./mcp-import-tools";
import { readReport } from "./reports";
import { stampOrg, venueFilter, shelfForUser, venueIsOnShelf, venueShelfWhere } from "./shelf";
import { changeBp } from "../model/report-shape";
import { reportInput } from "../model/report-ranges";
import { LIVE } from "./audit";
import type { AppHostTypes } from "@polaris/app-host";

type AppMcpToolHandler = AppHostTypes["AppMcpToolHandler"];

/** The most open orders one answer lists, as the manifest's list answer allows. */
const MAX_ORDERS = 200;

const str = (value: unknown) => (typeof value === "string" && value ? value : null);

/** The orders still open, newest first: in one venue, or in all of them. */
const openOrders: AppMcpToolHandler = async (input, context) => {
    const venueId = str(input.venueId);
    // Only the venues on the caller's personal shelf: another organization's are not listed.
    const rows = await prisma.hospitalityOrder.findMany({
        // A check asked for is still open: it has not been paid.
        where: { status: { in: LIVE }, ...(await venueFilter(venueId, context.userId)) },
        orderBy: { openedAt: "desc" },
        take: MAX_ORDERS,
        select: { id: true, venueId: true, tableId: true, label: true, covers: true, total: true, waiterName: true, openedAt: true }
    });
    const tableIds = [...new Set(rows.flatMap((row) => (row.tableId ? [row.tableId] : [])))];
    const tables = tableIds.length
        ? await prisma.hospitalityTable.findMany({ where: { id: { in: tableIds } }, select: { id: true, name: true } })
        : [];
    const tableName = new Map(tables.map((table) => [table.id, table.name]));
    return {
        output: {
            count: rows.length,
            items: rows.map((row) => ({
                orderId: row.id,
                venueId: row.venueId,
                table: (row.tableId && tableName.get(row.tableId)) || row.label,
                covers: row.covers,
                total: row.total,
                waiter: row.waiterName,
                openedAt: row.openedAt.toISOString()
            }))
        }
    };
};

/** Whether a product can be ordered: everywhere, or in one venue (its own setting there wins). */
const availability: AppMcpToolHandler = async (input, context) => {
    const productId = str(input.productId);
    const venueId = str(input.venueId);
    // Another organization's venue reads as gone.
    if (venueId && !(await venueIsOnShelf(await shelfForUser(context.userId), venueId))) return { refused: (await hospitalityT())("orders.gone") };
    const owner = venueId ? await venueCatalogOwner(venueId) : stampOrg(await shelfForUser(context.userId));
    const product = productId
        ? await asCatalogOwner(owner, async () => await prisma.hospitalityProduct.findUnique({ where: { id: productId }, select: { id: true, name: true, available: true } }))
        : null;
    if (!product) return { refused: (await hospitalityT())("automation.productGone") };
    const override = venueId
        ? await prisma.hospitalityPriceOverride.findUnique({
              where: { venueId_productId: { venueId, productId: product.id } },
              select: { available: true }
          })
        : null;
    return { output: { productId: product.id, name: product.name, available: product.available && (override?.available ?? true) } };
};

/** The most products one sales answer lists, best sellers first. */
const MAX_PRODUCTS = 50;

/**
 * Sales over a period at one venue (or the first): the totals, what the same
 * stretch before made, and the best sellers. Amounts in cents.
 */
const sales: AppMcpToolHandler = async (input, context) => {
    const parsed = reportInput.safeParse({
        venueId: str(input.venueId),
        preset: str(input.period) ?? (str(input.from) ? "custom" : "today"),
        from: str(input.from) ?? undefined,
        to: str(input.to) ?? str(input.from) ?? undefined
    });
    if (!parsed.success) return { refused: (await hospitalityT())("errors.checkInput") };
    const report = await readReport(parsed.data, new Date(), venueShelfWhere(await shelfForUser(context.userId)));
    if (!report) return { refused: (await hospitalityT())("service.noFloor") };
    const totals = report.totals;
    const change = changeBp(totals.sales, report.previous.sales);
    return {
        output: {
            venueId: report.venue.id,
            venue: report.venue.name,
            currency: report.venue.currency,
            from: report.range.from,
            to: report.range.to,
            timeZone: report.range.zone,
            sales: totals.sales,
            net: totals.net,
            checks: totals.orders,
            covers: totals.covers,
            averageCheck: totals.averageCheck,
            tips: totals.tips,
            discounts: totals.discounts,
            comps: totals.comps,
            promotions: totals.promotions,
            serviceCharge: totals.service,
            voids: totals.voids.amount,
            refunds: totals.refunded,
            previousSales: report.previous.sales,
            changePercent: change === null ? 0 : change / 100,
            count: Math.min(report.products.length, MAX_PRODUCTS),
            items: report.products.slice(0, MAX_PRODUCTS).map((p) => ({ name: p.name, category: p.category ?? "", quantity: p.quantity, gross: p.gross }))
        }
    };
};

export const hospitalityMcpTools: Readonly<Record<string, AppMcpToolHandler>> = {
    hospitality_open_orders: openOrders,
    hospitality_product_availability: availability,
    hospitality_sales: sales,
    ...hospitalityImportMcpTools
};
