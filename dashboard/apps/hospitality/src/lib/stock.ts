/**
 * Stock: items, their levels per venue, the movements ledger, recipes, the
 * low-stock bell and the sold-out-by-stock switch, and counts.
 *
 * When stock leaves (one rule, everywhere):
 * - A line takes its stock when it is sent to its station. A line never sent
 *   (a drink served from the bar, a check paid without Send) takes it when its
 *   check closes, paid or walked out.
 * - Once taken it never comes back on its own: a void after Send, a refund or
 *   a reopened check leave it taken, since the dish was made or the drink
 *   poured; a line voided before Send took nothing. Anything that went back on
 *   the shelf is put back with an adjustment, by a person, with a reason.
 * - A remake takes its stock again, recorded as waste with the remake's reason.
 * - A line is taken once (`stockAt` on the line). A reopened or split line
 *   carries it, so its copy never takes again.
 *
 * Stock never stands in the way of service: it is taken after the order's own
 * change is stored, in a transaction of its own, and a failure there is logged
 * and caught up when the check closes (anything still untaken is taken then).
 *
 * Every write to one venue's stock holds that venue's stock lock, so the
 * summed level, the threshold crossing and the sold-out decision are read and
 * written by one writer at a time.
 *
 * Server-only.
 */

import { z } from "zod";
import { sharedGroups } from "./modifier-sets";
import { setRefsOf, withShared } from "../model/modifiers";
import { Prisma } from "@polaris/db";
import { prisma as unscoped } from "@polaris/db";
import { adoptVenueCatalog, inVenueCatalog, prisma } from "./catalog-owner";
import { HospitalityRefusal } from "./outcome";
import { publishHospitalityChange } from "./live";
import { tellStockLow } from "./manager-alerts";
import * as events from "./events";
import { audit, type Actor } from "./audit";
import { openVenueShelf, venueOnShelf, venueShelfWhere } from "./shelf";
import { modifierGroupSchema } from "../model/schemas";
import { compatible, costOf, fromBase, readUnit, roundQuantity, type StockUnit } from "../model/stock-units";
import {
    consumption,
    countVariance,
    crossing,
    holdChanges,
    marginBp,
    needsOf,
    averageCost,
    recipeCost,
    stockValue,
    type MovementKind,
    type ResaleLink
} from "../model/stock";
import type { ItemInput, ItemQuery, MovementInput, MovementQuery, RecipeInput, StockImportRow } from "../model/stock-schemas";

type Tx = Prisma.TransactionClient;

export interface StockVenue {
    readonly id: string;
    readonly name: string;
    readonly currency: string;
    readonly pricesIncludeTax: boolean;
    readonly autoSoldOut: boolean;
}

/** The venue a stock screen works on: the one asked for, else the first. */
export async function stockVenue(venueId: string | null, shelf: Prisma.HospitalityVenueWhereInput = {}): Promise<StockVenue | null> {
    const select = { id: true, name: true, currency: true, pricesIncludeTax: true, stockAutoSoldOut: true } as const;
    // A venue off the open workspace's shelf - another organization's - reads as gone.
    const own = venueId ? await prisma.hospitalityVenue.findFirst({ where: { id: venueId, ...shelf }, select }) : null;
    if (venueId && !own) throw new HospitalityRefusal("orders.gone");
    const row = own ?? (await prisma.hospitalityVenue.findFirst({ where: { archivedAt: null, ...shelf }, select, orderBy: [{ position: "asc" }, { createdAt: "asc" }] }));
    if (row) await adoptVenueCatalog(row.id);
    return row ? { id: row.id, name: row.name, currency: row.currency, pricesIncludeTax: row.pricesIncludeTax, autoSoldOut: row.stockAutoSoldOut } : null;
}

async function venueOrRefuse(venueId: string | null, actor: Actor): Promise<StockVenue> {
    const venue = await stockVenue(venueId, venueShelfWhere(await openVenueShelf(actor)));
    if (!venue) throw new HospitalityRefusal("stock.noVenue");
    return venue;
}

// ---------------------------------------------------------------- the ledger

export interface MoveDraft {
    readonly itemId: string;
    readonly kind: MovementKind;
    /** Signed base units. */
    readonly quantity: number;
    /** Signed cents; worked out at the item's cost when absent. */
    readonly value?: number;
    readonly reason?: string;
    readonly orderId?: string | null;
    readonly lineId?: string | null;
    readonly purchaseOrderId?: string | null;
    readonly countId?: string | null;
    readonly id?: string;
}

/** What a stock write changed, for the bell and the sold-out check after it commits. */
export interface StockEffect {
    readonly venueId: string;
    readonly itemIds: readonly string[];
    readonly down: ReadonlyArray<{ itemId: string; name: string; unit: StockUnit; onHand: number; low: number; since: Date }>;
}

/** One venue's stock, one writer at a time, until the transaction ends. */
export async function lockStock(tx: Tx, venueId: string): Promise<void> {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`polaris.hospitality.stock:${venueId}`}))`;
}

/**
 * Writes movements and keeps each item's level at the sum of them, in the
 * caller's transaction (which must hold `lockStock`). Answers which items
 * crossed their threshold going down, for the bell after commit.
 */
export async function writeMovements(tx: Tx, venueId: string, moves: readonly MoveDraft[], byName: string): Promise<StockEffect> {
    const real = moves.filter((m) => roundQuantity(m.quantity) !== 0);
    const itemIds = [...new Set(real.map((m) => m.itemId))];
    if (itemIds.length === 0) return { venueId, itemIds: [], down: [] };
    const [items, levels] = await Promise.all([
        tx.hospitalityStockItem.findMany({ where: { id: { in: itemIds } }, select: { id: true, name: true, unit: true, cost: true } }),
        tx.hospitalityStockLevel.findMany({ where: { venueId, itemId: { in: itemIds } } })
    ]);
    const item = new Map(items.map((i) => [i.id, i]));
    const level = new Map(levels.map((l) => [l.itemId, l]));
    const at = new Date();
    await tx.hospitalityStockMovement.createMany({
        data: real.flatMap((m) => {
            const it = item.get(m.itemId);
            if (!it) return [];
            const quantity = roundQuantity(m.quantity);
            return [{
                ...(m.id ? { id: m.id } : {}),
                venueId,
                itemId: m.itemId,
                kind: m.kind,
                quantity,
                value: m.value ?? Math.round(costOf(quantity, readUnit(it.unit), it.cost)),
                reason: m.reason ?? "",
                orderId: m.orderId ?? null,
                lineId: m.lineId ?? null,
                purchaseOrderId: m.purchaseOrderId ?? null,
                countId: m.countId ?? null,
                byName,
                at
            }];
        }),
        skipDuplicates: true
    });
    const down: Array<StockEffect["down"][number]> = [];
    for (const itemId of itemIds) {
        const it = item.get(itemId);
        if (!it) continue;
        const delta = roundQuantity(real.filter((m) => m.itemId === itemId).reduce((s, m) => s + m.quantity, 0));
        const before = level.get(itemId);
        const onHand = roundQuantity((before?.onHand ?? 0) + delta);
        const low = before?.low ?? null;
        const turn = crossing(onHand, low, before?.lowSince != null);
        const lowSince = turn === "down" ? at : turn === "up" ? null : (before?.lowSince ?? null);
        await tx.hospitalityStockLevel.upsert({
            where: { venueId_itemId: { venueId, itemId } },
            create: { venueId, itemId, onHand, lowSince },
            update: { onHand, lowSince }
        });
        if (turn === "down" && low !== null) {
            const unit = readUnit(it.unit);
            down.push({ itemId, name: it.name, unit, onHand: fromBase(onHand, unit), low: fromBase(low, unit), since: at });
        }
    }
    return { venueId, itemIds, down };
}

/**
 * After a stock write has committed: the managers hear about each item that
 * reached its threshold, and dishes that can no longer be made are sold out
 * (or put back) where the venue asked for it. Never throws.
 */
export async function afterStock(effect: StockEffect | null, actorId: string): Promise<void> {
    if (!effect || effect.itemIds.length === 0) return;
    try {
        for (const d of effect.down) await tellStockLow({ venueId: effect.venueId, itemId: d.itemId, name: d.name, unit: d.unit, onHand: d.onHand, low: d.low, since: d.since });
        await reviewHolds(effect.venueId, effect.itemIds, actorId);
    } catch (caught) {
        console.error("hospitality: what follows a stock change failed:", caught);
    }
}

function optionsOf(raw: unknown): Array<{ id: string; name: string }> {
    const groups = z.array(modifierGroupSchema).safeParse(raw ?? []);
    return groups.success ? groups.data.flatMap((g) => g.options.map((o) => ({ id: o.id, name: o.name }))) : [];
}

/** A product's own options and those of the shared groups it uses, each once. */
async function allOptionsOf(product: { modifiers: unknown; modifierSets?: string[] | null; category?: { modifierSets?: string[] | null } | null }): Promise<Array<{ id: string; name: string }>> {
    const refs = setRefsOf(product);
    const library = refs.length > 0 ? await sharedGroups(refs) : [];
    const all = [...optionsOf(product.modifiers), ...withShared([], refs, library).flatMap((g) => g.options.map((o) => ({ id: o.id, name: o.name })))];
    return all.filter((o, i) => all.findIndex((x) => x.id === o.id) === i);
}

async function resaleLinks(db: Tx | typeof prisma, where: Prisma.HospitalityStockItemWhereInput): Promise<ResaleLink[]> {
    const rows = await db.hospitalityStockItem.findMany({ where: { ...where, productId: { not: null }, archivedAt: null }, select: { id: true, productId: true, unit: true } });
    return rows.map((r) => ({ productId: r.productId!, itemId: r.id, unit: readUnit(r.unit) }));
}

export type TakeWhich = { readonly lineIds: readonly string[] } | { readonly orderId: string };

/**
 * Takes the stock of order lines not taken yet (see the rule at the top). A
 * remake passes `kind` "waste" and its reason. Never throws: service goes on,
 * and what was not taken is taken when the check closes.
 */
export async function takeStock(venueId: string, which: TakeWhich, actor: Actor, kind: "sale" | "waste" = "sale", reason = ""): Promise<void> {
    return inVenueCatalog(venueId, () => takeFromStock(venueId, which, actor, kind, reason));
}

async function takeFromStock(venueId: string, which: TakeWhich, actor: Actor, kind: "sale" | "waste", reason: string): Promise<void> {
    try {
        if ("lineIds" in which && which.lineIds.length === 0) return;
        const effect = await prisma.$transaction(async (tx) => {
            await lockStock(tx, venueId);
            const lines = await tx.hospitalityOrderLine.findMany({
                where: { ...("lineIds" in which ? { id: { in: [...which.lineIds] } } : { orderId: which.orderId }), stockAt: null, status: { not: "void" } },
                select: { id: true, orderId: true, productId: true, quantity: true, modifiers: true }
            });
            if (lines.length === 0) return null;
            await tx.hospitalityOrderLine.updateMany({ where: { id: { in: lines.map((l) => l.id) }, stockAt: null }, data: { stockAt: new Date() } });
            const productIds = [...new Set(lines.flatMap((l) => (l.productId ? [l.productId] : [])))];
            if (productIds.length === 0) return null;
            const [recipes, resale, products] = await Promise.all([
                tx.hospitalityRecipe.findMany({ where: { productId: { in: productIds } }, select: { productId: true, optionId: true, itemId: true, quantity: true } }),
                resaleLinks(tx, { productId: { in: productIds } }),
                tx.hospitalityProduct.findMany({ where: { id: { in: productIds } }, select: { id: true, modifiers: true, modifierSets: true, category: { select: { modifierSets: true } } } })
            ]);
            if (recipes.length === 0 && resale.length === 0) return null;
            // A product's own options and those of the shared groups it uses.
            const library = await sharedGroups(products.flatMap(setRefsOf));
            const options = new Map(products.map((p) => [p.id, [...optionsOf(p.modifiers), ...withShared([], setRefsOf(p), library).flatMap((g) => g.options.map((o) => ({ id: o.id, name: o.name })))]]));
            const sold = lines.map((l) => ({ id: l.id, productId: l.productId, quantity: l.quantity, modifiers: readNames(l.modifiers) }));
            const orderOf = new Map(lines.map((l) => [l.id, l.orderId]));
            const takes = consumption(sold, recipes, resale, options);
            return writeMovements(tx, venueId, takes.map((t) => ({ itemId: t.itemId, kind, quantity: -t.quantity, lineId: t.lineId, orderId: orderOf.get(t.lineId) ?? null, reason })), actor.name);
        });
        await afterStock(effect, actor.id);
    } catch (caught) {
        console.error("hospitality: stock could not be taken for a sale; it is taken when the check closes:", caught);
    }
}

function readNames(raw: unknown): Array<{ id?: string; name: string; count?: number }> {
    const chosen = z.array(z.object({ id: z.string().optional(), name: z.string(), count: z.number().int().positive().optional() })).safeParse(raw ?? []);
    return chosen.success ? chosen.data : [];
}

/**
 * Sells out the dishes whose recipe the venue's stock can no longer make, and
 * puts back the ones it sold out once they can be made again - only where the
 * venue turned it on. A dish a person sold out is never put back here.
 */
export async function reviewHolds(venueId: string, itemIds: readonly string[], actorId: string): Promise<void> {
    return inVenueCatalog(venueId, () => reviewVenueHolds(venueId, itemIds, actorId));
}

async function reviewVenueHolds(venueId: string, itemIds: readonly string[], actorId: string): Promise<void> {
    const venue = await prisma.hospitalityVenue.findUnique({ where: { id: venueId }, select: { stockAutoSoldOut: true } });
    if (!venue?.stockAutoSoldOut) return;
    const touching = await prisma.hospitalityRecipe.findMany({ where: { itemId: { in: [...itemIds] }, optionId: "" }, select: { productId: true } });
    const linked = await resaleLinks(prisma, { id: { in: [...itemIds] } });
    const productIds = [...new Set([...touching.map((r) => r.productId), ...linked.map((l) => l.productId)])];
    if (productIds.length === 0) return;
    const [recipes, resale, held] = await Promise.all([
        prisma.hospitalityRecipe.findMany({ where: { productId: { in: productIds }, optionId: "" }, select: { productId: true, optionId: true, itemId: true, quantity: true } }),
        resaleLinks(prisma, { productId: { in: productIds } }),
        prisma.hospitalityStockHold.findMany({ where: { venueId, productId: { in: productIds } }, select: { productId: true } })
    ]);
    const products = productIds.map((productId) => ({ productId, needs: needsOf(productId, recipes, resale) }));
    const needed = [...new Set(products.flatMap((p) => p.needs.map((n) => n.itemId)))];
    const levels = await prisma.hospitalityStockLevel.findMany({ where: { venueId, itemId: { in: needed } }, select: { itemId: true, onHand: true } });
    const { hold, lift } = holdChanges(products, new Map(levels.map((l) => [l.itemId, l.onHand])), new Set(held.map((h) => h.productId)));
    await applyHolds(venueId, hold, lift, actorId);
}

async function applyHolds(venueId: string, hold: readonly string[], lift: readonly string[], actorId: string): Promise<void> {
    if (hold.length === 0 && lift.length === 0) return;
    await prisma.$transaction(async (tx) => {
        for (const productId of hold) {
            await tx.hospitalityStockHold.upsert({ where: { venueId_productId: { venueId, productId } }, create: { venueId, productId }, update: {} });
            await tx.hospitalityPriceOverride.upsert({ where: { venueId_productId: { venueId, productId } }, create: { venueId, productId, available: false }, update: { available: false } });
        }
        for (const productId of lift) {
            await tx.hospitalityStockHold.deleteMany({ where: { venueId, productId } });
            await tx.hospitalityPriceOverride.updateMany({ where: { venueId, productId }, data: { available: true } });
        }
    });
    const at = new Date();
    for (const productId of hold) events.productAvailability(productId, venueId, false, at);
    for (const productId of lift) events.productAvailability(productId, venueId, true, at);
    publishHospitalityChange({ venueId, actorId, topic: "menu" });
}

/** The venue's sold-out-by-stock switch. Turning it off puts back what it sold out; on, it checks every recipe now. */
export async function setAutoSoldOut(venueId: string, on: boolean, actor: Actor): Promise<void> {
    await venueOnShelf(actor, venueId);
    await prisma.hospitalityVenue.update({ where: { id: venueId }, data: { stockAutoSoldOut: on } });
    await audit(prisma, actor, { venueId, kind: "stock.autoSoldOut", payload: { on } });
    if (!on) {
        const held = await prisma.hospitalityStockHold.findMany({ where: { venueId }, select: { productId: true } });
        await applyHolds(venueId, [], held.map((h) => h.productId), actor.id);
        return;
    }
    const [recipeItems, resaleItems] = await Promise.all([
        prisma.hospitalityRecipe.findMany({ where: { optionId: "" }, select: { itemId: true }, distinct: ["itemId"], take: 10_000 }),
        prisma.hospitalityStockItem.findMany({ where: { productId: { not: null }, archivedAt: null }, select: { id: true }, take: 10_000 })
    ]);
    await reviewHolds(venueId, [...new Set([...recipeItems.map((r) => r.itemId), ...resaleItems.map((r) => r.id)])], actor.id);
}

// ---------------------------------------------------------------- items

export interface StockItemView {
    readonly id: string;
    readonly name: string;
    readonly unit: StockUnit;
    readonly sku: string | null;
    readonly barcode: string | null;
    readonly cost: number;
    readonly category: string;
    readonly productId: string | null;
    readonly productName: string | null;
    readonly supplierId: string | null;
    readonly supplierName: string | null;
    /** Base units at this venue. */
    readonly onHand: number;
    readonly low: number | null;
    readonly par: number | null;
    /** Cents. */
    readonly value: number;
    readonly isLow: boolean;
}

export interface StockItemsView {
    readonly venue: StockVenue;
    readonly items: StockItemView[];
    readonly categories: string[];
    /** The whole venue's stock at cost, in cents, and how many items are low. */
    readonly value: number;
    readonly lowCount: number;
    /** More matched than were sent: the search narrows it. */
    readonly more: boolean;
}

function itemSearch(q: string): Prisma.HospitalityStockItemWhereInput {
    if (!q) return {};
    return { OR: [{ name: { contains: q, mode: "insensitive" } }, { sku: q }, { barcode: q }] };
}

async function lowItemIds(venueId: string): Promise<string[]> {
    const rows = await prisma.$queryRaw<Array<{ itemId: string }>>`
        SELECT "itemId" FROM "HospitalityStockLevel"
        WHERE "venueId" = ${venueId}::uuid AND "low" IS NOT NULL AND "onHand" <= "low"
        LIMIT 5000`;
    return rows.map((r) => r.itemId);
}

/** Items of the stock with their level at one venue: searched on the server, at most `take`. */
export async function readItems(query: ItemQuery, shelf: Prisma.HospitalityVenueWhereInput = {}): Promise<StockItemsView | null> {
    const venue = await stockVenue(query.venueId, shelf);
    if (!venue) return null;
    const lowIds = await lowItemIds(venue.id);
    const where: Prisma.HospitalityStockItemWhereInput = {
        archivedAt: null,
        ...itemSearch(query.q),
        ...(query.category ? { category: query.category } : {}),
        ...(query.low ? { id: { in: lowIds } } : {})
    };
    const [rows, categories, totals] = await Promise.all([
        prisma.hospitalityStockItem.findMany({ where, orderBy: [{ name: "asc" }, { id: "asc" }], ...(query.after ? { cursor: { id: query.after }, skip: 1 } : {}), take: query.take + 1 }),
        prisma.hospitalityStockItem.findMany({ where: { archivedAt: null, category: { not: "" } }, select: { category: true }, distinct: ["category"], orderBy: { category: "asc" }, take: 200 }),
        prisma.$queryRaw<Array<{ value: number | null }>>`
            SELECT SUM(l."onHand" * i."cost" / CASE i."unit" WHEN 'kg' THEN 1000 WHEN 'l' THEN 1000 ELSE 1 END)::float8 AS "value"
            FROM "HospitalityStockLevel" l JOIN "HospitalityStockItem" i ON i."id" = l."itemId"
            WHERE l."venueId" = ${venue.id}::uuid AND i."archivedAt" IS NULL AND l."onHand" > 0`
    ]);
    const items = rows.slice(0, query.take);
    const [levels, products, suppliers] = await Promise.all([
        prisma.hospitalityStockLevel.findMany({ where: { venueId: venue.id, itemId: { in: items.map((i) => i.id) } } }),
        prisma.hospitalityProduct.findMany({ where: { id: { in: items.flatMap((i) => (i.productId ? [i.productId] : [])) } }, select: { id: true, name: true } }),
        prisma.hospitalitySupplier.findMany({ where: { id: { in: items.flatMap((i) => (i.supplierId ? [i.supplierId] : [])) } }, select: { id: true, name: true } })
    ]);
    const level = new Map(levels.map((l) => [l.itemId, l]));
    const product = new Map(products.map((p) => [p.id, p.name]));
    const supplier = new Map(suppliers.map((s) => [s.id, s.name]));
    const low = new Set(lowIds);
    return {
        venue,
        items: items.map((i) => {
            const l = level.get(i.id);
            const unit = readUnit(i.unit);
            const onHand = l?.onHand ?? 0;
            return {
                id: i.id,
                name: i.name,
                unit,
                sku: i.sku,
                barcode: i.barcode,
                cost: i.cost,
                category: i.category,
                productId: i.productId,
                productName: i.productId ? (product.get(i.productId) ?? null) : null,
                supplierId: i.supplierId,
                supplierName: i.supplierId ? (supplier.get(i.supplierId) ?? null) : null,
                onHand,
                low: l?.low ?? null,
                par: l?.par ?? null,
                value: Math.max(0, stockValue(onHand, unit, i.cost)),
                isLow: low.has(i.id)
            };
        }),
        categories: categories.map((c) => c.category),
        value: Math.round(totals[0]?.value ?? 0),
        lowCount: lowIds.length,
        more: rows.length > query.take
    };
}

/** Creates or edits an item, and this venue's threshold and par level. */
export async function saveItem(input: ItemInput, actor: Actor): Promise<string> {
    if (input.venueId) await venueOrRefuse(input.venueId, actor);
    // What the item points at must be in the same catalog.
    if (input.productId && !(await prisma.hospitalityProduct.findUnique({ where: { id: input.productId }, select: { id: true } }))) throw new HospitalityRefusal("orders.gone");
    if (input.supplierId && !(await prisma.hospitalitySupplier.findUnique({ where: { id: input.supplierId }, select: { id: true } }))) throw new HospitalityRefusal("stock.supplierGone");
    if (input.productId) {
        const owner = await prisma.hospitalityStockItem.findFirst({ where: { productId: input.productId, id: input.id ? { not: input.id } : undefined, archivedAt: null }, select: { name: true } });
        if (owner) throw new HospitalityRefusal("stock.productLinked", { name: owner.name });
    }
    const data = {
        name: input.name,
        unit: input.unit,
        sku: input.sku,
        barcode: input.barcode,
        cost: input.cost,
        category: input.category,
        productId: input.productId,
        supplierId: input.supplierId
    };
    if (input.id) {
        const was = await prisma.hospitalityStockItem.findUnique({ where: { id: input.id }, select: { unit: true } });
        if (!was) throw new HospitalityRefusal("stock.itemGone");
        // Quantities are stored in the base unit: a bottle cannot become a kilo under them.
        if (!compatible(readUnit(was.unit), input.unit)) throw new HospitalityRefusal("stock.unitKind");
    }
    const id = await prisma.$transaction(async (tx) => {
        // A product sold as one item stops being an earlier, archived item's.
        if (input.productId) await tx.hospitalityStockItem.updateMany({ where: { productId: input.productId, archivedAt: { not: null } }, data: { productId: null } });
        const saved = input.id
            ? await tx.hospitalityStockItem.update({ where: { id: input.id }, data, select: { id: true } })
            : await tx.hospitalityStockItem.create({ data, select: { id: true } });
        if (input.venueId) {
            await lockStock(tx, input.venueId);
            const level = await tx.hospitalityStockLevel.findUnique({ where: { venueId_itemId: { venueId: input.venueId, itemId: saved.id } } });
            const onHand = level?.onHand ?? 0;
            // Setting the threshold is looking at it: no bell for what is already under it, and none until it rises above.
            const lowSince = input.low !== null && onHand <= input.low ? (level?.lowSince ?? new Date()) : null;
            await tx.hospitalityStockLevel.upsert({
                where: { venueId_itemId: { venueId: input.venueId, itemId: saved.id } },
                create: { venueId: input.venueId, itemId: saved.id, low: input.low, par: input.par, lowSince },
                update: { low: input.low, par: input.par, lowSince }
            });
        }
        return saved.id;
    });
    if (input.venueId) await audit(prisma, actor, { venueId: input.venueId, subjectId: id, kind: input.id ? "stock.item.edit" : "stock.item.add", payload: { name: input.name, unit: input.unit, cost: input.cost, low: input.low, par: input.par } });
    if (input.venueId) await afterStock({ venueId: input.venueId, itemIds: [id], down: [] }, actor.id);
    return id;
}

/** Archives an item; one a recipe still uses is refused by name, so the recipe is changed first. */
export async function archiveItem(id: string): Promise<void> {
    if (!(await prisma.hospitalityStockItem.findUnique({ where: { id }, select: { id: true } }))) throw new HospitalityRefusal("stock.itemGone");
    const uses = await prisma.hospitalityRecipe.findMany({ where: { itemId: id }, select: { productId: true }, take: 1 });
    if (uses[0]) {
        const product = await prisma.hospitalityProduct.findUnique({ where: { id: uses[0].productId }, select: { name: true } });
        throw new HospitalityRefusal("stock.inRecipe", { name: product?.name ?? "" });
    }
    await prisma.hospitalityStockItem.updateMany({ where: { id, archivedAt: null }, data: { archivedAt: new Date(), productId: null } });
}

/** Items by name, code or barcode, for a picker: at most `take`. */
export async function searchItems(q: string, take: number): Promise<Array<{ id: string; name: string; unit: StockUnit; cost: number; category: string }>> {
    const rows = await prisma.hospitalityStockItem.findMany({
        where: { archivedAt: null, ...itemSearch(q) },
        orderBy: { name: "asc" },
        select: { id: true, name: true, unit: true, cost: true, category: true },
        take
    });
    return rows.map((r) => ({ ...r, unit: readUnit(r.unit) }));
}

/** Products by name, for linking an item sold as it is: at most `take`. */
export async function searchProducts(q: string, take: number): Promise<Array<{ id: string; name: string }>> {
    return prisma.hospitalityProduct.findMany({
        where: q ? { name: { contains: q, mode: "insensitive" } } : {},
        orderBy: { name: "asc" },
        select: { id: true, name: true },
        take
    });
}

/**
 * Items from a spreadsheet: an item with the same name (case and accents
 * aside, as the reader folds them) is updated, any other is added; a starting
 * quantity is an adjustment at this venue. Importing the same sheet twice
 * changes nothing the second time but the quantities, which it sets again.
 */
export async function importItems(venueId: string, rows: readonly StockImportRow[], actor: Actor): Promise<{ added: number; updated: number }> {
    const venue = await venueOrRefuse(venueId, actor);
    const existing = await prisma.hospitalityStockItem.findMany({ where: { archivedAt: null }, select: { id: true, name: true, unit: true }, take: 20_000 });
    const key = (name: string) => name.normalize("NFD").replace(/[̀-ͯ]/g, "").trim().toLowerCase();
    const byName = new Map(existing.map((e) => [key(e.name), e]));
    let added = 0;
    let updated = 0;
    const effect = await prisma.$transaction(async (tx) => {
        await lockStock(tx, venue.id);
        const moves: MoveDraft[] = [];
        for (const row of rows) {
            const found = byName.get(key(row.name));
            const data = { name: row.name, unit: row.unit, sku: row.sku, barcode: row.barcode, cost: row.cost, category: row.category };
            let id: string;
            if (found) {
                if (!compatible(readUnit(found.unit), row.unit)) continue;
                await tx.hospitalityStockItem.update({ where: { id: found.id }, data });
                id = found.id;
                updated += 1;
            } else {
                id = (await tx.hospitalityStockItem.create({ data, select: { id: true } })).id;
                added += 1;
            }
            const level = await tx.hospitalityStockLevel.findUnique({ where: { venueId_itemId: { venueId: venue.id, itemId: id } } });
            if (row.low !== null || row.par !== null || !level) {
                await tx.hospitalityStockLevel.upsert({
                    where: { venueId_itemId: { venueId: venue.id, itemId: id } },
                    create: { venueId: venue.id, itemId: id, low: row.low, par: row.par },
                    update: { ...(row.low !== null ? { low: row.low } : {}), ...(row.par !== null ? { par: row.par } : {}) }
                });
            }
            if (row.onHand !== null) moves.push({ itemId: id, kind: "adjust", quantity: row.onHand - (level?.onHand ?? 0), reason: "import" });
        }
        return writeMovements(tx, venue.id, moves, actor.name);
    }, { timeout: 60_000 });
    await audit(prisma, actor, { venueId: venue.id, kind: "stock.import", payload: { added, updated } });
    await afterStock(effect, actor.id);
    return { added, updated };
}

// ---------------------------------------------------------------- movements

/** Waste, an adjustment or a purchase received outside an order. A retry with the same id records once. */
export async function recordMovement(input: MovementInput, actor: Actor): Promise<void> {
    await venueOrRefuse(input.venueId, actor);
    const effect = await prisma.$transaction(async (tx) => {
        await lockStock(tx, input.venueId);
        if (await tx.hospitalityStockMovement.findUnique({ where: { id: input.id }, select: { id: true } })) return null;
        const item = await tx.hospitalityStockItem.findUnique({ where: { id: input.itemId }, select: { id: true, unit: true, cost: true } });
        if (!item) throw new HospitalityRefusal("stock.itemGone");
        const unit = readUnit(item.unit);
        const quantity = input.kind === "waste" ? -Math.abs(input.quantity) : input.quantity;
        let value: number | undefined;
        if (input.kind === "purchase" && input.unitCost !== null) {
            const all = await tx.hospitalityStockLevel.aggregate({ where: { itemId: item.id }, _sum: { onHand: true } });
            await tx.hospitalityStockItem.update({ where: { id: item.id }, data: { cost: averageCost(all._sum.onHand ?? 0, item.cost, quantity, input.unitCost) } });
            value = Math.round(costOf(quantity, unit, input.unitCost));
        }
        return writeMovements(tx, input.venueId, [{ id: input.id, itemId: item.id, kind: input.kind, quantity, value, reason: input.reason }], actor.name);
    });
    await afterStock(effect, actor.id);
}

export interface MovementView {
    readonly id: string;
    readonly itemId: string;
    readonly itemName: string;
    readonly unit: StockUnit;
    readonly kind: string;
    readonly quantity: number;
    readonly value: number;
    readonly reason: string;
    readonly byName: string;
    readonly at: string;
    readonly orderId: string | null;
    readonly purchaseOrderId: string | null;
    readonly countId: string | null;
}

/**
 * The items a venue's ledger names. Names come from the venue's own catalog
 * only. A venue that changed organization keeps history naming the old one's
 * items: those give their unit, so quantities still read right, and no name.
 */
export async function ledgerItems(venueId: string, ids: readonly string[]) {
    const select = { id: true, name: true, unit: true, cost: true, archivedAt: true } as const;
    const own = await inVenueCatalog(venueId, () => prisma.hospitalityStockItem.findMany({ where: { id: { in: [...ids] } }, select }));
    const found = new Map(own.map((i) => [i.id, i]));
    const others = ids.filter((id) => !found.has(id));
    if (others.length) {
        for (const i of await unscoped.hospitalityStockItem.findMany({ where: { id: { in: others } }, select: { id: true, unit: true } }))
            found.set(i.id, { ...i, name: "", cost: 0, archivedAt: null });
    }
    return found;
}

/** The ledger, newest first, a page at a time. */
export async function readMovements(query: MovementQuery, shelf: Prisma.HospitalityVenueWhereInput = {}): Promise<{ venue: StockVenue; movements: MovementView[]; more: boolean } | null> {
    const venue = await stockVenue(query.venueId, shelf);
    if (!venue) return null;
    const rows = await prisma.hospitalityStockMovement.findMany({
        where: {
            venueId: venue.id,
            ...(query.itemId ? { itemId: query.itemId } : {}),
            ...(query.kind ? { kind: query.kind } : {}),
            ...(query.before ? { at: { lt: new Date(query.before) } } : {})
        },
        orderBy: [{ at: "desc" }, { id: "desc" }],
        take: query.take + 1
    });
    const page = rows.slice(0, query.take);
    const item = await ledgerItems(venue.id, [...new Set(page.map((m) => m.itemId))]);
    return {
        venue,
        movements: page.map((m) => ({
            id: m.id,
            itemId: m.itemId,
            itemName: item.get(m.itemId)?.name ?? "",
            unit: readUnit(item.get(m.itemId)?.unit ?? "unit"),
            kind: m.kind,
            quantity: m.quantity,
            value: m.value,
            reason: m.reason,
            byName: m.byName,
            at: m.at.toISOString(),
            orderId: m.orderId,
            purchaseOrderId: m.purchaseOrderId,
            countId: m.countId
        })),
        more: rows.length > query.take
    };
}

// ---------------------------------------------------------------- recipes

export interface RecipeView {
    readonly product: { id: string; name: string; price: number; taxRateBp: number };
    readonly taxIncluded: boolean;
    readonly currency: string;
    readonly options: Array<{ id: string; name: string }>;
    /** Rows per option id ("" is the product itself). */
    readonly rows: Record<string, Array<{ itemId: string; name: string; unit: StockUnit; itemUnit: StockUnit; quantity: number; cost: number }>>;
    /** The item this product is sold as, when it has no recipe. */
    readonly resale: { itemId: string; name: string; unit: StockUnit; cost: number } | null;
    /** Cents per one sold (the product's own recipe, or its resale item), and the margin in basis points. */
    readonly cost: number;
    readonly margin: number | null;
}

export async function readRecipe(productId: string, venueId: string | null, shelf: Prisma.HospitalityVenueWhereInput = {}): Promise<RecipeView> {
    // The venue first: it decides whose catalog the product is looked up in.
    const venue = await stockVenue(venueId, shelf);
    const product = await prisma.hospitalityProduct.findUnique({ where: { id: productId }, select: { id: true, name: true, price: true, taxRateBp: true, modifiers: true, modifierSets: true, category: { select: { modifierSets: true } } } });
    if (!product) throw new HospitalityRefusal("orders.gone");
    const [recipes, resaleItem, override] = await Promise.all([
        prisma.hospitalityRecipe.findMany({ where: { productId }, orderBy: { id: "asc" } }),
        prisma.hospitalityStockItem.findFirst({ where: { productId, archivedAt: null }, select: { id: true, name: true, unit: true, cost: true } }),
        venue ? prisma.hospitalityPriceOverride.findUnique({ where: { venueId_productId: { venueId: venue.id, productId } }, select: { price: true } }) : null
    ]);
    const items = await prisma.hospitalityStockItem.findMany({ where: { id: { in: recipes.map((r) => r.itemId) } }, select: { id: true, name: true, unit: true, cost: true } });
    const item = new Map(items.map((i) => [i.id, i]));
    const rows: RecipeView["rows"] = {};
    for (const r of recipes) {
        const it = item.get(r.itemId);
        if (!it) continue;
        (rows[r.optionId] ??= []).push({ itemId: r.itemId, name: it.name, unit: readUnit(r.unit), itemUnit: readUnit(it.unit), quantity: r.quantity, cost: it.cost });
    }
    const own = rows[""] ?? [];
    const resale = resaleItem ? { itemId: resaleItem.id, name: resaleItem.name, unit: readUnit(resaleItem.unit), cost: resaleItem.cost } : null;
    const cost = own.length > 0 ? recipeCost(own.map((r) => ({ quantity: r.quantity, unit: r.itemUnit, cost: r.cost }))) : (resale?.cost ?? 0);
    const price = override?.price ?? product.price;
    const taxIncluded = venue?.pricesIncludeTax ?? true;
    return {
        product: { id: product.id, name: product.name, price, taxRateBp: product.taxRateBp },
        taxIncluded,
        currency: venue?.currency ?? "EUR",
        options: await allOptionsOf(product),
        rows,
        resale,
        cost,
        margin: own.length > 0 || resale ? marginBp(price, product.taxRateBp, taxIncluded, cost) : null
    };
}

/** A product's (or one option's) recipe as a whole: what is sent replaces what was there. */
export async function saveRecipe(input: RecipeInput, actor: Actor): Promise<void> {
    const product = await prisma.hospitalityProduct.findUnique({ where: { id: input.productId }, select: { id: true, modifiers: true, modifierSets: true, category: { select: { modifierSets: true } } } });
    if (!product) throw new HospitalityRefusal("orders.gone");
    if (input.optionId && !(await allOptionsOf(product)).some((o) => o.id === input.optionId)) throw new HospitalityRefusal("orders.gone");
    const items = await prisma.hospitalityStockItem.findMany({ where: { id: { in: input.rows.map((r) => r.itemId) }, archivedAt: null }, select: { id: true, unit: true } });
    const unit = new Map(items.map((i) => [i.id, readUnit(i.unit)]));
    for (const row of input.rows) {
        const own = unit.get(row.itemId);
        if (!own) throw new HospitalityRefusal("stock.itemGone");
        if (!compatible(own, row.unit)) throw new HospitalityRefusal("stock.unitKind");
    }
    await prisma.$transaction(async (tx) => {
        await tx.hospitalityRecipe.deleteMany({ where: { productId: input.productId, optionId: input.optionId } });
        if (input.rows.length > 0) {
            await tx.hospitalityRecipe.createMany({ data: input.rows.map((r) => ({ productId: input.productId, optionId: input.optionId, itemId: r.itemId, quantity: roundQuantity(r.quantity), unit: r.unit })) });
        }
    });
    const venues = await prisma.hospitalityVenue.findMany({ where: { stockAutoSoldOut: true }, select: { id: true }, take: 100 });
    for (const v of venues) await reviewHolds(v.id, input.rows.map((r) => r.itemId), actor.id).catch((caught: unknown) => console.error("hospitality: sold-out check after a recipe change failed:", caught));
}

export interface RecipeCostRow {
    readonly productId: string;
    readonly name: string;
    readonly category: string;
    readonly price: number;
    /** Null: no recipe and not sold as a stock item. */
    readonly cost: number | null;
    readonly margin: number | null;
}

/** Every product's cost and margin at one venue's prices, searched on the server, at most `take`. */
export async function recipeOverview(venueId: string | null, q: string, take: number, shelf: Prisma.HospitalityVenueWhereInput = {}): Promise<{ venue: StockVenue; rows: RecipeCostRow[]; more: boolean } | null> {
    const venue = await stockVenue(venueId, shelf);
    if (!venue) return null;
    const products = await prisma.hospitalityProduct.findMany({
        where: q ? { name: { contains: q, mode: "insensitive" } } : {},
        orderBy: [{ name: "asc" }],
        select: { id: true, name: true, price: true, taxRateBp: true, category: { select: { name: true } } },
        take: take + 1
    });
    const page = products.slice(0, take);
    const ids = page.map((p) => p.id);
    const [recipes, resale, overrides] = await Promise.all([
        prisma.hospitalityRecipe.findMany({ where: { productId: { in: ids }, optionId: "" }, select: { productId: true, itemId: true, quantity: true } }),
        prisma.hospitalityStockItem.findMany({ where: { productId: { in: ids }, archivedAt: null }, select: { productId: true, cost: true } }),
        prisma.hospitalityPriceOverride.findMany({ where: { venueId: venue.id, productId: { in: ids } }, select: { productId: true, price: true } })
    ]);
    const items = await prisma.hospitalityStockItem.findMany({ where: { id: { in: [...new Set(recipes.map((r) => r.itemId))] } }, select: { id: true, unit: true, cost: true } });
    const item = new Map(items.map((i) => [i.id, i]));
    const price = new Map(overrides.flatMap((o) => (o.price === null ? [] : [[o.productId, o.price] as const])));
    const resaleCost = new Map(resale.map((r) => [r.productId!, r.cost]));
    return {
        venue,
        rows: page.map((p) => {
            const own = recipes.filter((r) => r.productId === p.id).flatMap((r) => {
                const it = item.get(r.itemId);
                return it ? [{ quantity: r.quantity, unit: readUnit(it.unit), cost: it.cost }] : [];
            });
            const cost = own.length > 0 ? recipeCost(own) : (resaleCost.get(p.id) ?? null);
            const sells = price.get(p.id) ?? p.price;
            return {
                productId: p.id,
                name: p.name,
                category: p.category.name,
                price: sells,
                cost,
                margin: cost === null ? null : marginBp(sells, p.taxRateBp, venue.pricesIncludeTax, cost)
            };
        }),
        more: products.length > take
    };
}

// ---------------------------------------------------------------- counts

export interface CountSummary {
    readonly id: string;
    readonly category: string;
    readonly status: string;
    readonly byName: string;
    readonly createdAt: string;
    readonly appliedAt: string | null;
    readonly lines: number;
    readonly counted: number;
    /** Cents: what the count found against the stock (when applied), negative is missing. */
    readonly value: number;
}

export async function readCounts(venueId: string | null, shelf: Prisma.HospitalityVenueWhereInput = {}): Promise<{ venue: StockVenue; counts: CountSummary[]; categories: string[] } | null> {
    const venue = await stockVenue(venueId, shelf);
    if (!venue) return null;
    const [counts, categories] = await Promise.all([
        prisma.hospitalityStockCount.findMany({ where: { venueId: venue.id }, orderBy: { createdAt: "desc" }, take: 30 }),
        prisma.hospitalityStockItem.findMany({ where: { archivedAt: null, category: { not: "" } }, select: { category: true }, distinct: ["category"], orderBy: { category: "asc" }, take: 200 })
    ]);
    const stats = await prisma.hospitalityStockCountLine.groupBy({
        by: ["countId"],
        where: { countId: { in: counts.map((c) => c.id) } },
        _count: { _all: true, counted: true },
        _sum: { value: true }
    });
    const stat = new Map(stats.map((s) => [s.countId, s]));
    return {
        venue,
        categories: categories.map((c) => c.category),
        counts: counts.map((c) => ({
            id: c.id,
            category: c.category,
            status: c.status,
            byName: c.byName,
            createdAt: c.createdAt.toISOString(),
            appliedAt: c.appliedAt?.toISOString() ?? null,
            lines: stat.get(c.id)?._count._all ?? 0,
            counted: stat.get(c.id)?._count.counted ?? 0,
            value: stat.get(c.id)?._sum.value ?? 0
        }))
    };
}

/** Opens a count sheet with every item of the category (or all); the same id again is the same sheet. */
export async function startCount(input: { id: string; venueId: string; category: string }, actor: Actor): Promise<string> {
    await venueOrRefuse(input.venueId, actor);
    const existing = await prisma.hospitalityStockCount.findUnique({ where: { id: input.id }, select: { venueId: true } });
    if (existing) {
        if (existing.venueId !== input.venueId) throw new HospitalityRefusal("orders.gone");
        return input.id;
    }
    const items = await prisma.hospitalityStockItem.findMany({ where: { archivedAt: null, ...(input.category ? { category: input.category } : {}) }, select: { id: true }, take: 20_000 });
    if (items.length === 0) throw new HospitalityRefusal("stock.countEmpty");
    await prisma.$transaction(async (tx) => {
        await tx.hospitalityStockCount.create({ data: { id: input.id, venueId: input.venueId, category: input.category, byName: actor.name } });
        await tx.hospitalityStockCountLine.createMany({ data: items.map((i) => ({ countId: input.id, itemId: i.id })), skipDuplicates: true });
    });
    await audit(prisma, actor, { venueId: input.venueId, subjectId: input.id, kind: "stock.count.start", payload: { category: input.category, items: items.length } });
    return input.id;
}

export interface CountLineView {
    readonly itemId: string;
    readonly name: string;
    readonly unit: StockUnit;
    readonly sku: string | null;
    readonly barcode: string | null;
    readonly cost: number;
    readonly counted: number | null;
    /** What the stock says now (open) or said when applied. */
    readonly expected: number;
    readonly variance: number | null;
    readonly value: number | null;
}

export interface CountView {
    readonly count: CountSummary & { venueId: string };
    readonly currency: string;
    readonly lines: CountLineView[];
    readonly more: boolean;
}

async function openCount(id: string) {
    const count = await prisma.hospitalityStockCount.findUnique({ where: { id } });
    if (!count) throw new HospitalityRefusal("stock.countGone");
    return count;
}

/** A count sheet: searched and filtered on the server, at most `take` rows; its totals cover all of it. */
/**
 * What was in stock when each line was counted: what is on hand now, less
 * whatever moved since (a sale during a count taken in service). The variance
 * is against that, or the count would put sold stock back.
 */
async function onHandWhenCounted(
    db: Tx | typeof prisma,
    venueId: string,
    lines: ReadonlyArray<{ itemId: string; countedAt?: Date | null }>,
    onHand: ReadonlyMap<string, number>
): Promise<Map<string, number>> {
    const counted = lines.filter((l) => l.countedAt);
    const found = new Map(onHand);
    if (counted.length === 0) return found;
    const first = new Date(Math.min(...counted.map((l) => l.countedAt!.getTime())));
    const since = await db.hospitalityStockMovement.findMany({
        where: { venueId, itemId: { in: counted.map((l) => l.itemId) }, at: { gt: first } },
        select: { itemId: true, quantity: true, at: true, kind: true }
    });
    const countedAt = new Map(counted.map((l) => [l.itemId, l.countedAt!]));
    for (const m of since) {
        const at = countedAt.get(m.itemId);
        if (at && m.kind !== "count" && m.at > at)
            found.set(m.itemId, roundQuantity((found.get(m.itemId) ?? 0) - m.quantity));
    }
    return found;
}

export async function readCount(input: { id: string; q: string; pending: boolean; take: number }): Promise<CountView> {
    const count = await openCount(input.id);
    const venue = await prisma.hospitalityVenue.findUnique({ where: { id: count.venueId }, select: { currency: true } });
    const all = await prisma.hospitalityStockCountLine.findMany({ where: { countId: count.id }, select: { itemId: true, counted: true, countedAt: true, expected: true, value: true } });
    const levels = await prisma.hospitalityStockLevel.findMany({ where: { venueId: count.venueId, itemId: { in: all.map((l) => l.itemId) } }, select: { itemId: true, onHand: true } });
    const onHand = await onHandWhenCounted(prisma, count.venueId, all, new Map(levels.map((l) => [l.itemId, l.onHand])));
    const items = await prisma.hospitalityStockItem.findMany({
        where: { id: { in: all.filter((l) => !input.pending || l.counted === null).map((l) => l.itemId) }, ...itemSearch(input.q) },
        orderBy: { name: "asc" },
        select: { id: true, name: true, unit: true, sku: true, barcode: true, cost: true },
        take: input.take + 1
    });
    const line = new Map(all.map((l) => [l.itemId, l]));
    const applied = count.status === "applied";
    const rows: CountLineView[] = items.slice(0, input.take).map((i) => {
        const l = line.get(i.id)!;
        const unit = readUnit(i.unit);
        const expected = applied ? (l.expected ?? 0) : (onHand.get(i.id) ?? 0);
        const found = countVariance([{ itemId: i.id, counted: l.counted, expected, unit, cost: i.cost }]).lines[0];
        return { itemId: i.id, name: i.name, unit, sku: i.sku, barcode: i.barcode, cost: i.cost, counted: l.counted, expected, variance: found?.variance ?? null, value: applied ? l.value : (found?.value ?? null) };
    });
    let value = 0;
    if (applied) value = all.reduce((s, l) => s + l.value, 0);
    else {
        const costs = await prisma.hospitalityStockItem.findMany({ where: { id: { in: all.filter((l) => l.counted !== null).map((l) => l.itemId) } }, select: { id: true, unit: true, cost: true } });
        const cost = new Map(costs.map((c) => [c.id, c]));
        value = countVariance(all.flatMap((l) => {
            const c = cost.get(l.itemId);
            return c ? [{ itemId: l.itemId, counted: l.counted, expected: onHand.get(l.itemId) ?? 0, unit: readUnit(c.unit), cost: c.cost }] : [];
        })).value;
    }
    return {
        count: {
            id: count.id,
            venueId: count.venueId,
            category: count.category,
            status: count.status,
            byName: count.byName,
            createdAt: count.createdAt.toISOString(),
            appliedAt: count.appliedAt?.toISOString() ?? null,
            lines: all.length,
            counted: all.filter((l) => l.counted !== null).length,
            value
        },
        currency: venue?.currency ?? "EUR",
        lines: rows,
        more: items.length > input.take
    };
}

/** One counted quantity (null clears it), on an open sheet. */
export async function setCounted(input: { id: string; itemId: string; counted: number | null }): Promise<void> {
    const count = await openCount(input.id);
    if (count.status !== "open") throw new HospitalityRefusal("stock.countClosed");
    const done = await prisma.hospitalityStockCountLine.updateMany({
        where: { countId: count.id, itemId: input.itemId },
        data: { counted: input.counted === null ? null : roundQuantity(input.counted), countedAt: input.counted === null ? null : new Date() }
    });
    if (done.count === 0) throw new HospitalityRefusal("stock.notInCount");
}

/** The item of a sheet a scanned or typed code names (barcode first, then the till code). */
export async function findInCount(id: string, code: string): Promise<{ itemId: string } | null> {
    const count = await openCount(id);
    const item = await prisma.hospitalityStockItem.findFirst({
        where: { archivedAt: null, OR: [{ barcode: code }, { sku: code }], id: { in: (await prisma.hospitalityStockCountLine.findMany({ where: { countId: count.id }, select: { itemId: true } })).map((l) => l.itemId) } },
        orderBy: { barcode: "asc" },
        select: { id: true }
    });
    return item ? { itemId: item.id } : null;
}

/**
 * Applies a count: for every counted item, what the stock says now is kept
 * as expected, the difference becomes a count movement, and its cost is kept
 * on the line. Uncounted items are left as they were. Applying twice changes
 * nothing the second time.
 */
export async function applyCount(id: string, actor: Actor): Promise<{ value: number }> {
    const count = await openCount(id);
    if (count.status === "applied") return { value: (await prisma.hospitalityStockCountLine.aggregate({ where: { countId: id }, _sum: { value: true } }))._sum.value ?? 0 };
    if (count.status !== "open") throw new HospitalityRefusal("stock.countClosed");
    const result = await prisma.$transaction(async (tx) => {
        await lockStock(tx, count.venueId);
        const moved = await tx.hospitalityStockCount.updateMany({ where: { id, status: "open" }, data: { status: "applied", appliedAt: new Date(), appliedByName: actor.name } });
        if (moved.count === 0) return null;
        const lines = await tx.hospitalityStockCountLine.findMany({ where: { countId: id, counted: { not: null } } });
        const [items, levels] = await Promise.all([
            tx.hospitalityStockItem.findMany({ where: { id: { in: lines.map((l) => l.itemId) } }, select: { id: true, unit: true, cost: true } }),
            tx.hospitalityStockLevel.findMany({ where: { venueId: count.venueId, itemId: { in: lines.map((l) => l.itemId) } }, select: { itemId: true, onHand: true } })
        ]);
        const item = new Map(items.map((i) => [i.id, i]));
        const now = new Map(levels.map((l) => [l.itemId, l.onHand]));
        const onHand = await onHandWhenCounted(tx, count.venueId, lines, now);
        const found = countVariance(lines.flatMap((l) => {
            const it = item.get(l.itemId);
            return it ? [{ itemId: l.itemId, counted: l.counted, expected: onHand.get(l.itemId) ?? 0, unit: readUnit(it.unit), cost: it.cost }] : [];
        }));
        for (const v of found.lines) {
            await tx.hospitalityStockCountLine.update({ where: { countId_itemId: { countId: id, itemId: v.itemId } }, data: { expected: onHand.get(v.itemId) ?? 0, value: v.value } });
        }
        const effect = await writeMovements(tx, count.venueId, found.lines.map((v) => ({ itemId: v.itemId, kind: "count" as const, quantity: v.variance, value: v.value, countId: id })), actor.name);
        await audit(tx, actor, { venueId: count.venueId, subjectId: id, kind: "stock.count.apply", payload: { counted: found.counted, value: found.value } });
        return { effect, value: found.value };
    });
    if (!result) return applyCount(id, actor);
    await afterStock(result.effect, actor.id);
    return { value: result.value };
}

export async function cancelCount(id: string, actor: Actor): Promise<void> {
    const count = await openCount(id);
    if (count.status === "canceled") return;
    if (count.status !== "open") throw new HospitalityRefusal("stock.countClosed");
    await prisma.hospitalityStockCount.updateMany({ where: { id, status: "open" }, data: { status: "canceled" } });
    await audit(prisma, actor, { venueId: count.venueId, subjectId: id, kind: "stock.count.cancel" });
}

/** Rows of what a count covers, for an action that checks the venue first. */
export async function countVenue(id: string): Promise<string> {
    return (await openCount(id)).venueId;
}

