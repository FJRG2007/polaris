/**
 * A venue that changes organization brings its menu, stock items, suppliers and
 * ticket printers with it (lib/catalog-owner).
 *
 * With no other venue left on the old shelf, every row moves and keeps its id.
 * Otherwise the venues staying behind keep their rows and the moving one gets
 * its own: rows only it uses (its areas' products, stock only it holds) move,
 * the rest are copied, or matched to an identical row the new shelf already
 * has so a venue moved back and forth does not fill the menu with duplicates.
 * Everything of the venue that pointed at a copied row is pointed at the copy.
 *
 * Paid checks and the stock ledger are history the database refuses to edit:
 * they keep the old ids, and carry their own names.
 *
 * Runs inside the transaction that moves the venue.
 *
 * Server-only.
 */

import { Prisma } from "@polaris/db";
import { asCatalogOwner, type CatalogOwner } from "./catalog-owner";

type Tx = Prisma.TransactionClient;
type Ids = Map<string, string>;

const CAP = 20_000;
const LIVE = ["open", "billed"];

/** A nullable JSON column as a write takes it. */
const json = (value: unknown) => (value === null || value === undefined ? Prisma.DbNull : (value as Prisma.InputJsonValue));

/** Every old id written in a JSON value, replaced by its copy's. Ids are unique, so text is enough. */
function swap<T>(value: T, ids: Ids): T {
    if (value === null || value === undefined || ids.size === 0) return value;
    let text = JSON.stringify(value);
    for (const [from, to] of ids) if (from !== to) text = text.split(from).join(to);
    return JSON.parse(text) as T;
}

const mapped = (ids: Ids, id: string) => ids.get(id) ?? id;

/** The first unclaimed row of the new shelf with the same key, claimed. */
function twins<R extends { id: string }>(rows: readonly R[], key: (row: R) => string) {
    const by = new Map<string, string[]>();
    for (const row of rows) by.set(key(row), [...(by.get(key(row)) ?? []), row.id]);
    return (row: R) => by.get(key(row))?.shift();
}

/** The printers the moving venue names: its own move with it, one a venue staying behind also names is copied. */
async function carryPrinters(tx: Tx, venueId: string, stayers: readonly string[], from: CatalogOwner, to: CatalogOwner): Promise<void> {
    const venues = await tx.hospitalityVenue.findMany({ where: { id: { in: [venueId, ...stayers] } }, select: { id: true, printers: true, cashDrawer: true }, take: CAP });
    const stations = await tx.hospitalityStation.findMany({ where: { venueId: { in: [venueId, ...stayers] }, printerId: { not: null } }, select: { venueId: true, printerId: true }, take: CAP });
    const named = (mine: boolean) =>
        JSON.stringify([venues.filter((v) => (v.id === venueId) === mine).map((v) => [v.printers, v.cashDrawer]), stations.filter((s) => (s.venueId === venueId) === mine).map((s) => s.printerId)]);
    const here = named(true);
    const there = named(false);
    const key = (p: { name: string; transport: string; address: string; holder: string | null }) => JSON.stringify([p.name, p.transport, p.address, p.holder]);
    const twin = twins(await tx.receiptPrinter.findMany({ where: { orgId: to }, take: CAP }), key);
    const ids: Ids = new Map();
    for (const printer of await tx.receiptPrinter.findMany({ where: { orgId: from }, take: CAP })) {
        if (!here.includes(printer.id)) continue;
        if (!there.includes(printer.id)) {
            await tx.receiptPrinter.updateMany({ where: { id: printer.id }, data: { orgId: to } });
            continue;
        }
        const { id, createdAt: _c, updatedAt: _u, orgId: _o, ...rest } = printer;
        ids.set(id, twin(printer) ?? (await tx.receiptPrinter.create({ data: { ...rest, orgId: to }, select: { id: true } })).id);
    }
    if (ids.size === 0) return;
    const venue = venues.find((v) => v.id === venueId);
    await tx.hospitalityVenue.updateMany({
        where: { id: venueId },
        data: { ...(venue?.printers ? { printers: json(swap(venue.printers, ids)) } : {}), ...(venue?.cashDrawer ? { cashDrawer: json(swap(venue.cashDrawer, ids)) } : {}) }
    });
    for (const [source, target] of ids) await tx.hospitalityStation.updateMany({ where: { venueId, printerId: source }, data: { printerId: target } });
}

export async function carryCatalog(tx: Tx, venueId: string, from: CatalogOwner, to: CatalogOwner): Promise<void> {
    if (from === to) return;
    const old = <T>(work: () => T) => asCatalogOwner(from, work);
    const next = <T>(work: () => T) => asCatalogOwner(to, work);

    const stayers = (await tx.hospitalityVenue.findMany({ where: { orgId: from, id: { not: venueId } }, select: { id: true }, take: CAP })).map((v) => v.id);
    if (stayers.length === 0) {
        const data = { orgId: to };
        await old(() => tx.hospitalityCategory.updateMany({ where: {}, data }));
        await old(() => tx.hospitalityModifierSet.updateMany({ where: {}, data }));
        await old(() => tx.hospitalityProduct.updateMany({ where: {}, data }));
        await old(() => tx.hospitalityStockItem.updateMany({ where: {}, data }));
        await old(() => tx.hospitalitySupplier.updateMany({ where: {}, data }));
        await tx.receiptPrinter.updateMany({ where: { orgId: from }, data });
        // The change log is append-only: its rows stay, and an undo offered before the move is not offered after.
        return;
    }

    await carryPrinters(tx, venueId, stayers, from, to);

    const areas = (await tx.hospitalityArea.findMany({ where: { venueId }, select: { id: true }, take: CAP })).map((a) => a.id);
    const ownArea = new Set(areas);

    // Shared option groups.
    const sets: Ids = new Map();
    const setKey = (s: { name: string; groups: unknown }) => JSON.stringify([s.name, s.groups]);
    const setTwin = twins(await next(() => tx.hospitalityModifierSet.findMany({ take: CAP })), setKey);
    for (const set of await old(() => tx.hospitalityModifierSet.findMany({ take: CAP }))) {
        const { id, createdAt: _c, updatedAt: _u, orgId: _o, groups, ...rest } = set;
        sets.set(id, setTwin(set) ?? (await next(() => tx.hospitalityModifierSet.create({ data: { ...rest, groups: json(groups) as Prisma.InputJsonValue }, select: { id: true } }))).id);
    }

    const categories: Ids = new Map();
    const categoryKey = (c: { name: string; station: string }) => JSON.stringify([c.name, c.station]);
    const categoryTwin = twins(await next(() => tx.hospitalityCategory.findMany({ take: CAP })), categoryKey);
    for (const category of await old(() => tx.hospitalityCategory.findMany({ take: CAP }))) {
        const { id, createdAt: _c, orgId: _o, translations, schedule, modifierSets, ...rest } = category;
        categories.set(
            id,
            categoryTwin(category) ??
                (
                    await next(() =>
                        tx.hospitalityCategory.create({
                            data: { ...rest, translations: json(translations), schedule: json(schedule), modifierSets: (modifierSets ?? []).map((s) => mapped(sets, s)) },
                            select: { id: true }
                        })
                    )
                ).id
        );
    }

    const products: Ids = new Map();
    const productKey = (p: { categoryId: string; name: string; price: number; areaId: string | null }) => JSON.stringify([p.categoryId, p.name, p.price, p.areaId]);
    const productTwin = twins(await next(() => tx.hospitalityProduct.findMany({ take: CAP })), productKey);
    const made: Array<{ id: string; upsellId: string | null; setMenu: unknown; buffet: unknown }> = [];
    for (const product of await old(() => tx.hospitalityProduct.findMany({ take: CAP }))) {
        // Another venue's area menu is not this venue's to take.
        if (product.areaId && !ownArea.has(product.areaId)) continue;
        const { id, createdAt: _c, updatedAt: _u, orgId: _o, translations, schedule, modifiers, modifierSets, setMenu, buffet, dayPrices, ...rest } = product;
        const categoryId = mapped(categories, rest.categoryId);
        const own = { categoryId, modifierSets: (modifierSets ?? []).map((s) => mapped(sets, s)) };
        if (product.areaId) {
            await old(() => tx.hospitalityProduct.updateMany({ where: { id }, data: { ...own, orgId: to } }));
            made.push({ id, upsellId: product.upsellId, setMenu, buffet });
            continue;
        }
        const twin = productTwin({ ...product, categoryId });
        if (twin) {
            products.set(id, twin);
            continue;
        }
        const copy = await next(() =>
            tx.hospitalityProduct.create({
                data: {
                    ...rest,
                    ...own,
                    translations: json(translations),
                    schedule: json(schedule),
                    modifiers: json(modifiers),
                    setMenu: json(setMenu),
                    buffet: json(buffet),
                    dayPrices: json(dayPrices)
                },
                select: { id: true }
            })
        );
        products.set(id, copy.id);
        made.push({ id: copy.id, upsellId: product.upsellId, setMenu, buffet });
    }
    // Set menus, buffets and "make it a meal" point at other rows: only now are all of them known.
    const named: Ids = new Map([...products, ...categories]);
    for (const row of made) {
        const upsellId = row.upsellId ? mapped(products, row.upsellId) : null;
        await next(() => tx.hospitalityProduct.updateMany({ where: { id: row.id }, data: { upsellId, ...(row.setMenu ? { setMenu: json(swap(row.setMenu, products)) } : {}), ...(row.buffet ? { buffet: json(swap(row.buffet, named)) } : {}) } }));
    }

    const suppliers: Ids = new Map();
    const supplierKey = (s: { name: string; taxId: string }) => JSON.stringify([s.name, s.taxId]);
    const supplierTwin = twins(await next(() => tx.hospitalitySupplier.findMany({ take: CAP })), supplierKey);
    for (const supplier of await old(() => tx.hospitalitySupplier.findMany({ take: CAP }))) {
        const { id, createdAt: _c, updatedAt: _u, orgId: _o, ...rest } = supplier;
        suppliers.set(id, supplierTwin(supplier) ?? (await next(() => tx.hospitalitySupplier.create({ data: rest, select: { id: true } }))).id);
    }

    const items: Ids = new Map();
    const itemKey = (i: { name: string; unit: string; sku: string | null }) => JSON.stringify([i.name, i.unit, i.sku]);
    const taken = await next(() => tx.hospitalityStockItem.findMany({ take: CAP }));
    const itemTwin = twins(taken, itemKey);
    const linked = new Set(taken.flatMap((i) => (i.productId ? [i.productId] : [])));
    const levels = await tx.hospitalityStockLevel.findMany({ where: { venueId: { in: [venueId, ...stayers] } }, select: { venueId: true, itemId: true }, take: CAP * 5 });
    const here = new Set(levels.filter((l) => l.venueId === venueId).map((l) => l.itemId));
    const there = new Set(levels.filter((l) => l.venueId !== venueId).map((l) => l.itemId));
    for (const item of await old(() => tx.hospitalityStockItem.findMany({ take: CAP }))) {
        const { id, createdAt: _c, updatedAt: _u, orgId: _o, ...rest } = item;
        // A product is sold as one item only.
        const wanted = rest.productId ? mapped(products, rest.productId) : null;
        const productId = wanted && !linked.has(wanted) ? wanted : null;
        const supplierId = rest.supplierId ? mapped(suppliers, rest.supplierId) : null;
        if (here.has(id) && !there.has(id)) {
            await old(() => tx.hospitalityStockItem.updateMany({ where: { id }, data: { orgId: to, productId: wanted, supplierId } }));
            continue;
        }
        const twin = itemTwin(item);
        if (twin) {
            items.set(id, twin);
            continue;
        }
        items.set(id, (await next(() => tx.hospitalityStockItem.create({ data: { ...rest, productId, supplierId }, select: { id: true } }))).id);
        if (productId) linked.add(productId);
    }

    // Recipes: a copied product gets its own, over the items of its shelf.
    for (const [source, target] of products) {
        const rows = await tx.hospitalityRecipe.findMany({ where: { productId: source }, take: CAP });
        if (rows.length === 0 || (await tx.hospitalityRecipe.count({ where: { productId: target } })) > 0) continue;
        await tx.hospitalityRecipe.createMany({
            data: rows.map(({ id: _id, ...row }) => ({ ...row, productId: target, itemId: mapped(items, row.itemId) }))
        });
    }

    // What the venue itself keeps about the rows.
    const venue = { venueId };
    for (const [source, target] of products) {
        const data = { productId: target };
        await tx.hospitalityPriceOverride.updateMany({ where: { ...venue, productId: source }, data });
        await tx.hospitalityStockHold.updateMany({ where: { ...venue, productId: source }, data });
        if (areas.length) await tx.hospitalityAreaOverride.updateMany({ where: { areaId: { in: areas }, productId: source }, data });
    }
    for (const [source, target] of categories) await tx.hospitalityRouting.updateMany({ where: { ...venue, categoryId: source }, data: { categoryId: target } });
    for (const [source, target] of [...products, ...categories, ...items]) {
        await tx.hospitalityImportKey.updateMany({ where: { ...venue, targetId: source }, data: { targetId: target } });
    }
    for (const promo of await tx.hospitalityPromotion.findMany({ where: venue, select: { id: true, productIds: true, categoryIds: true, slots: true }, take: CAP })) {
        await tx.hospitalityPromotion.update({
            where: { id: promo.id },
            data: {
                productIds: (promo.productIds ?? []).map((p) => mapped(products, p)),
                categoryIds: (promo.categoryIds ?? []).map((c) => mapped(categories, c)),
                ...(promo.slots ? { slots: json(swap(promo.slots, new Map([...products, ...categories]))) } : {})
            }
        });
    }
    const program = await tx.hospitalityLoyaltyProgram.findUnique({ where: { groupId: venueId }, select: { stampCategoryIds: true } });
    if (program) await tx.hospitalityLoyaltyProgram.update({ where: { groupId: venueId }, data: { stampCategoryIds: program.stampCategoryIds.map((c) => mapped(categories, c)) } });
    for (const [source, target] of items) await tx.hospitalityStockLevel.updateMany({ where: { ...venue, itemId: source }, data: { itemId: target } });
    for (const [source, target] of suppliers) await tx.hospitalityPurchaseOrder.updateMany({ where: { ...venue, supplierId: source }, data: { supplierId: target } });
    const purchases = (await tx.hospitalityPurchaseOrder.findMany({ where: venue, select: { id: true }, take: CAP })).map((p) => p.id);
    const counts = (await tx.hospitalityStockCount.findMany({ where: venue, select: { id: true }, take: CAP })).map((c) => c.id);
    for (const [source, target] of items) {
        if (purchases.length) await tx.hospitalityPurchaseLine.updateMany({ where: { purchaseOrderId: { in: purchases }, itemId: source }, data: { itemId: target } });
        if (counts.length) await tx.hospitalityStockCountLine.updateMany({ where: { countId: { in: counts }, itemId: source }, data: { itemId: target } });
    }
    const open = (await tx.hospitalityOrder.findMany({ where: { ...venue, status: { in: LIVE } }, select: { id: true }, take: CAP })).map((o) => o.id);
    if (open.length) {
        for (const [source, target] of products) await tx.hospitalityOrderLine.updateMany({ where: { orderId: { in: open }, productId: source }, data: { productId: target } });
    }
}
