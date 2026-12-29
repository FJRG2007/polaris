/**
 * Suppliers and purchase orders. An order is a draft until it is sent (by
 * whatever means the venue uses: printed, downloaded, pasted into an email),
 * then received in one or more deliveries, or canceled. Receiving adds the
 * stock at the venue and moves each item's cost to the weighted average of
 * what was on hand and what arrived (model/stock `averageCost`), across every
 * venue, since the cost is the item's.
 *
 * A delivery carries an id made on the screen, kept in the audit trail, so a
 * retried receive adds nothing twice. An order's own id is the screen's too.
 *
 * Server-only.
 */

import { type Prisma } from "@polaris/db";
import { prisma } from "./catalog-owner";
import { openVenueShelf, venueShelfWhere } from "./shelf";
import { HospitalityRefusal } from "./outcome";
import { audit, nextNumber, type Actor } from "./audit";
import { afterStock, lockStock, stockVenue, writeMovements, type StockVenue } from "./stock";
import { averageCost, receivedStatus, suggestPurchase, type PurchaseStatus } from "../model/stock";
import { costOf, readUnit, roundQuantity, type StockUnit } from "../model/stock-units";
import type { PurchaseInput, ReceiveInput, SupplierInput } from "../model/stock-schemas";

export interface SupplierView {
    readonly id: string;
    readonly name: string;
    readonly taxId: string;
    readonly contact: string;
    readonly email: string;
    readonly phone: string;
    readonly leadDays: number;
    readonly note: string;
}

export async function readSuppliers(q: string, take: number): Promise<{ suppliers: SupplierView[]; more: boolean }> {
    const rows = await prisma.hospitalitySupplier.findMany({
        where: { archivedAt: null, ...(q ? { OR: [{ name: { contains: q, mode: "insensitive" } }, { taxId: q }] } : {}) },
        orderBy: { name: "asc" },
        select: { id: true, name: true, taxId: true, contact: true, email: true, phone: true, leadDays: true, note: true },
        take: take + 1
    });
    return { suppliers: rows.slice(0, take), more: rows.length > take };
}

export async function saveSupplier(input: SupplierInput): Promise<string> {
    const { id, ...data } = input;
    if (id) {
        const done = await prisma.hospitalitySupplier.updateMany({ where: { id, archivedAt: null }, data });
        if (done.count === 0) throw new HospitalityRefusal("stock.supplierGone");
        return id;
    }
    return (await prisma.hospitalitySupplier.create({ data, select: { id: true } })).id;
}

/** Archives a supplier; its orders and items keep their history, and its items are left with none. */
export async function archiveSupplier(id: string): Promise<void> {
    await prisma.$transaction([
        prisma.hospitalitySupplier.updateMany({ where: { id, archivedAt: null }, data: { archivedAt: new Date() } }),
        prisma.hospitalityStockItem.updateMany({ where: { supplierId: id }, data: { supplierId: null } })
    ]);
}

export interface PurchaseLineView {
    readonly id: string;
    readonly itemId: string;
    readonly name: string;
    readonly sku: string | null;
    readonly unit: StockUnit;
    readonly quantity: number;
    readonly received: number;
    readonly unitCost: number;
    /** Cents for what was ordered. */
    readonly total: number;
}

export interface PurchaseView {
    readonly id: string;
    readonly venueId: string;
    readonly number: number;
    readonly status: PurchaseStatus;
    readonly supplier: SupplierView;
    readonly note: string;
    readonly byName: string;
    readonly createdAt: string;
    readonly sentAt: string | null;
    readonly receivedAt: string | null;
    readonly version: number;
    readonly total: number;
    readonly lines: PurchaseLineView[];
}

export interface PurchaseSummary {
    readonly id: string;
    readonly number: number;
    readonly status: PurchaseStatus;
    readonly supplierName: string;
    readonly createdAt: string;
    readonly lines: number;
    readonly total: number;
}

function readStatus(value: string): PurchaseStatus {
    return value === "sent" || value === "partial" || value === "received" || value === "canceled" ? value : "draft";
}

const lineTotal = (quantity: number, unit: StockUnit, unitCost: number) => Math.round(costOf(quantity, unit, unitCost));

export async function readPurchases(venueId: string | null, status: string, take: number, shelf: Prisma.HospitalityVenueWhereInput = {}): Promise<{ venue: StockVenue; orders: PurchaseSummary[]; more: boolean } | null> {
    const venue = await stockVenue(venueId, shelf);
    if (!venue) return null;
    const filter = status === "all" ? {} : status === "open" ? { status: { in: ["draft", "sent", "partial"] } } : { status };
    const rows = await prisma.hospitalityPurchaseOrder.findMany({
        where: { venueId: venue.id, ...filter },
        orderBy: { createdAt: "desc" },
        include: { lines: { select: { itemId: true, quantity: true, unitCost: true } } },
        take: take + 1
    });
    const page = rows.slice(0, take);
    const [suppliers, items] = await Promise.all([
        prisma.hospitalitySupplier.findMany({ where: { id: { in: [...new Set(page.map((o) => o.supplierId))] } }, select: { id: true, name: true } }),
        prisma.hospitalityStockItem.findMany({ where: { id: { in: [...new Set(page.flatMap((o) => o.lines.map((l) => l.itemId)))] } }, select: { id: true, unit: true } })
    ]);
    const supplier = new Map(suppliers.map((s) => [s.id, s.name]));
    const unit = new Map(items.map((i) => [i.id, readUnit(i.unit)]));
    return {
        venue,
        orders: page.map((o) => ({
            id: o.id,
            number: o.number,
            status: readStatus(o.status),
            supplierName: supplier.get(o.supplierId) ?? "",
            createdAt: o.createdAt.toISOString(),
            lines: o.lines.length,
            total: o.lines.reduce((s, l) => s + lineTotal(l.quantity, unit.get(l.itemId) ?? "unit", l.unitCost), 0)
        })),
        more: rows.length > take
    };
}

export async function readPurchase(id: string): Promise<PurchaseView> {
    const order = await prisma.hospitalityPurchaseOrder.findUnique({ where: { id }, include: { lines: { orderBy: { id: "asc" } } } });
    if (!order) throw new HospitalityRefusal("stock.purchaseGone");
    const [supplier, items] = await Promise.all([
        prisma.hospitalitySupplier.findUnique({ where: { id: order.supplierId }, select: { id: true, name: true, taxId: true, contact: true, email: true, phone: true, leadDays: true, note: true } }),
        prisma.hospitalityStockItem.findMany({ where: { id: { in: order.lines.map((l) => l.itemId) } }, select: { id: true, name: true, sku: true, unit: true } })
    ]);
    const item = new Map(items.map((i) => [i.id, i]));
    const lines = order.lines.map((l) => {
        const it = item.get(l.itemId);
        const unit = readUnit(it?.unit ?? "unit");
        return { id: l.id, itemId: l.itemId, name: it?.name ?? "", sku: it?.sku ?? null, unit, quantity: l.quantity, received: l.received, unitCost: l.unitCost, total: lineTotal(l.quantity, unit, l.unitCost) };
    });
    return {
        id: order.id,
        venueId: order.venueId,
        number: order.number,
        status: readStatus(order.status),
        supplier: supplier ?? { id: order.supplierId, name: "", taxId: "", contact: "", email: "", phone: "", leadDays: 0, note: "" },
        note: order.note,
        byName: order.byName,
        createdAt: order.createdAt.toISOString(),
        sentAt: order.sentAt?.toISOString() ?? null,
        receivedAt: order.receivedAt?.toISOString() ?? null,
        version: order.version,
        total: lines.reduce((s, l) => s + l.total, 0),
        lines
    };
}

/** Saves a draft: a new one gets the venue's next number; an existing one must still be a draft as the screen saw it. */
export async function savePurchase(input: PurchaseInput, actor: Actor): Promise<string> {
    const venue = await stockVenue(input.venueId, venueShelfWhere(await openVenueShelf(actor)));
    if (!venue) throw new HospitalityRefusal("stock.noVenue");
    const supplier = await prisma.hospitalitySupplier.findFirst({ where: { id: input.supplierId, archivedAt: null }, select: { id: true } });
    if (!supplier) throw new HospitalityRefusal("stock.supplierGone");
    const known = await prisma.hospitalityStockItem.count({ where: { id: { in: input.lines.map((l) => l.itemId) } } });
    if (known !== input.lines.length) throw new HospitalityRefusal("stock.itemGone");
    const lines = input.lines.map((l) => ({ itemId: l.itemId, quantity: roundQuantity(l.quantity), unitCost: l.unitCost }));
    await prisma.$transaction(async (tx) => {
        const existing = await tx.hospitalityPurchaseOrder.findUnique({ where: { id: input.id }, select: { venueId: true, status: true, version: true } });
        if (existing) {
            if (existing.venueId !== input.venueId) throw new HospitalityRefusal("stock.purchaseGone");
            // A retried create (no version) of the order already stored changes nothing.
            if (input.version === undefined) return;
            const done = await tx.hospitalityPurchaseOrder.updateMany({
                where: { id: input.id, status: "draft", version: input.version },
                data: { supplierId: input.supplierId, note: input.note, version: { increment: 1 } }
            });
            if (done.count === 0) throw new HospitalityRefusal(existing.status === "draft" ? "orders.changed" : "stock.purchaseNotDraft");
            await tx.hospitalityPurchaseLine.deleteMany({ where: { purchaseOrderId: input.id } });
        } else {
            const number = await nextNumber(tx, `${input.venueId}:purchase`);
            await tx.hospitalityPurchaseOrder.create({ data: { id: input.id, venueId: input.venueId, supplierId: input.supplierId, number, note: input.note, byName: actor.name } });
        }
        await tx.hospitalityPurchaseLine.createMany({ data: lines.map((l) => ({ ...l, purchaseOrderId: input.id })) });
        await audit(tx, actor, { venueId: input.venueId, subjectId: input.id, kind: existing ? "purchase.edit" : "purchase.add", payload: { supplierId: input.supplierId, lines: lines.length } });
    });
    return input.id;
}

/** Sent (a draft goes out) or canceled (anything not fully received). The same status again changes nothing. */
export async function setPurchaseStatus(id: string, status: "sent" | "canceled", version: number, actor: Actor): Promise<void> {
    const order = await prisma.hospitalityPurchaseOrder.findUnique({ where: { id }, select: { venueId: true, status: true, version: true } });
    if (!order) throw new HospitalityRefusal("stock.purchaseGone");
    if (order.status === status) return;
    const from = status === "sent" ? ["draft"] : ["draft", "sent", "partial"];
    if (!from.includes(order.status)) throw new HospitalityRefusal("stock.purchaseNotDraft");
    await prisma.$transaction(async (tx) => {
        const done = await tx.hospitalityPurchaseOrder.updateMany({
            where: { id, version, status: { in: from } },
            data: { status, version: { increment: 1 }, ...(status === "sent" ? { sentAt: new Date() } : {}) }
        });
        if (done.count === 0) throw new HospitalityRefusal("orders.changed");
        await audit(tx, actor, { venueId: order.venueId, subjectId: id, kind: `purchase.${status}` });
    });
}

/**
 * One delivery: each line's quantity arrives at its price, the venue's stock
 * goes up, each item's cost moves to the weighted average, and the order is
 * received in full or in part. A delivery already recorded changes nothing.
 */
export async function receivePurchase(input: ReceiveInput, actor: Actor): Promise<{ status: PurchaseStatus }> {
    const head = await prisma.hospitalityPurchaseOrder.findUnique({ where: { id: input.id }, select: { venueId: true } });
    if (!head) throw new HospitalityRefusal("stock.purchaseGone");
    const result = await prisma.$transaction(async (tx) => {
        await lockStock(tx, head.venueId);
        if (await tx.hospitalityAuditEvent.findFirst({ where: { subjectId: input.deliveryId, kind: "purchase.receive" }, select: { id: true } })) return null;
        const order = await tx.hospitalityPurchaseOrder.findUniqueOrThrow({ where: { id: input.id }, include: { lines: true } });
        if (!["draft", "sent", "partial"].includes(order.status)) throw new HospitalityRefusal("stock.purchaseClosed");
        if (order.version !== input.version) throw new HospitalityRefusal("orders.changed");
        const byId = new Map(order.lines.map((l) => [l.id, l]));
        const arriving = input.lines.filter((l) => l.quantity > 0);
        if (arriving.some((l) => !byId.has(l.lineId))) throw new HospitalityRefusal("orders.changed");
        const items = await tx.hospitalityStockItem.findMany({ where: { id: { in: arriving.map((l) => byId.get(l.lineId)!.itemId) } }, select: { id: true, unit: true, cost: true } });
        const item = new Map(items.map((i) => [i.id, i]));
        const moves = [];
        for (const a of arriving) {
            const line = byId.get(a.lineId)!;
            const it = item.get(line.itemId);
            if (!it) continue;
            const quantity = roundQuantity(a.quantity);
            const everywhere = await tx.hospitalityStockLevel.aggregate({ where: { itemId: it.id }, _sum: { onHand: true } });
            const cost = averageCost(everywhere._sum.onHand ?? 0, it.cost, quantity, a.unitCost);
            await tx.hospitalityStockItem.update({ where: { id: it.id }, data: { cost } });
            // The same item twice in one delivery averages on the cost just written.
            item.set(it.id, { ...it, cost });
            await tx.hospitalityPurchaseLine.update({ where: { id: line.id }, data: { received: roundQuantity(line.received + quantity), unitCost: a.unitCost } });
            line.received = roundQuantity(line.received + quantity);
            moves.push({ itemId: it.id, kind: "purchase" as const, quantity, value: Math.round(costOf(quantity, readUnit(it.unit), a.unitCost)), purchaseOrderId: order.id });
        }
        const effect = await writeMovements(tx, order.venueId, moves, actor.name);
        const status = receivedStatus(order.lines, readStatus(order.status));
        await tx.hospitalityPurchaseOrder.update({
            where: { id: order.id },
            data: { status, version: { increment: 1 }, ...(status === "received" ? { receivedAt: new Date() } : {}), ...(order.sentAt ? {} : { sentAt: new Date() }) }
        });
        await audit(tx, actor, { venueId: order.venueId, subjectId: input.deliveryId, kind: "purchase.receive", payload: { purchaseOrderId: order.id, number: order.number, lines: moves.map((m) => ({ itemId: m.itemId, quantity: m.quantity, value: m.value })) } });
        return { effect, status };
    });
    if (!result) {
        const now = await prisma.hospitalityPurchaseOrder.findUniqueOrThrow({ where: { id: input.id }, select: { status: true } });
        return { status: readStatus(now.status) };
    }
    await afterStock(result.effect, actor.id);
    return { status: result.status };
}

/**
 * Draft orders from what is low at a venue, up to each item's par level, one
 * per supplier. Items already on an open order of the venue are left out, and
 * items with no supplier are counted so the screen can say so.
 */
export async function suggestPurchases(venueId: string, ids: readonly string[], actor: Actor): Promise<{ created: string[]; noSupplier: number }> {
    const venue = await stockVenue(venueId, venueShelfWhere(await openVenueShelf(actor)));
    if (!venue) throw new HospitalityRefusal("stock.noVenue");
    const lowRows = await prisma.$queryRaw<Array<{ itemId: string; onHand: number; low: number; par: number | null }>>`
        SELECT l."itemId", l."onHand", l."low", l."par" FROM "HospitalityStockLevel" l
        JOIN "HospitalityStockItem" i ON i."id" = l."itemId"
        WHERE l."venueId" = ${venue.id}::uuid AND l."low" IS NOT NULL AND l."onHand" <= l."low" AND i."archivedAt" IS NULL
        LIMIT 5000`;
    const onOrder = await prisma.hospitalityPurchaseLine.findMany({
        where: { itemId: { in: lowRows.map((r) => r.itemId) }, order: { venueId: venue.id, status: { in: ["draft", "sent", "partial"] } } },
        select: { itemId: true }
    });
    const ordered = new Set(onOrder.map((l) => l.itemId));
    const items = await prisma.hospitalityStockItem.findMany({ where: { id: { in: lowRows.map((r) => r.itemId) } }, select: { id: true, unit: true, cost: true, supplierId: true } });
    const item = new Map(items.map((i) => [i.id, i]));
    const groups = suggestPurchase(
        lowRows.flatMap((r) => {
            const it = item.get(r.itemId);
            return it && !ordered.has(r.itemId) ? [{ itemId: r.itemId, supplierId: it.supplierId, onHand: r.onHand, low: r.low, par: r.par, unit: readUnit(it.unit), cost: it.cost }] : [];
        })
    );
    const noSupplier = groups.get("")?.length ?? 0;
    const suppliers = await prisma.hospitalitySupplier.findMany({ where: { id: { in: [...groups.keys()].filter(Boolean) }, archivedAt: null }, select: { id: true } });
    const created: string[] = [];
    let next = 0;
    for (const s of suppliers) {
        const id = ids[next++];
        if (!id) break;
        const lines = groups.get(s.id) ?? [];
        await savePurchase({ id, venueId: venue.id, supplierId: s.id, note: "", lines: lines.map((l) => ({ itemId: l.itemId, quantity: l.quantity, unitCost: l.unitCost })) }, actor);
        created.push(id);
    }
    return { created, noSupplier };
}
