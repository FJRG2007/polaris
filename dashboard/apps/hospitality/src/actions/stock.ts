"use server";

/**
 * Everything the Stock tab asks the server. Stock is the manager's: every
 * action needs `hospitality.manage` (a linked device never reaches it, whatever
 * its role), and every input is validated before any work.
 */

import { z } from "zod";
import * as stock from "../lib/stock";
import * as purchasing from "../lib/purchasing";
import { readStockReport } from "../lib/stock-reports";
import { openVenueShelf, venueShelfWhere } from "../lib/shelf";
import { invalid, outcome, type Outcome } from "../lib/outcome";
import { scoped } from "../lib/reach";
import {
    autoSoldOutInput,
    countCodeInput,
    countEntryInput,
    countQuery,
    countStartInput,
    idOnly,
    itemInput,
    itemQuery,
    movementInput,
    movementQuery,
    productOnly,
    purchaseInput,
    purchaseQuery,
    purchaseStatusInput,
    receiveInput,
    recipeInput,
    stockImportInput,
    stockReportInput,
    suggestInput,
    supplierInput,
    supplierQuery,
    venueOnly
} from "../model/stock-schemas";
import type { StockReport } from "../model/stock-report";

const search = z.object({ q: z.string().trim().max(80).default(""), take: z.number().int().min(1).max(200).default(200) });

export async function readStockItemsAction(raw: unknown): Promise<Outcome<{ view: stock.StockItemsView | null }>> {
    const input = itemQuery.safeParse(raw);
    if (!input.success) return invalid();
    return outcome("hospitality.stock.read", async (user) => ({ view: await stock.readItems(input.data, venueShelfWhere(await openVenueShelf(user))) }));
}

export async function saveStockItemAction(raw: unknown): Promise<Outcome<{ id: string }>> {
    const input = itemInput.safeParse(raw);
    if (!input.success) return invalid();
    return outcome("hospitality.stock.write", scoped(input.data, async (user) => ({ id: await stock.saveItem(input.data, user) })));
}

export async function archiveStockItemAction(raw: unknown): Promise<Outcome<object>> {
    const input = idOnly.safeParse(raw);
    if (!input.success) return invalid();
    return outcome("hospitality.stock.write", async () => (await stock.archiveItem(input.data.id), {}));
}

export async function searchStockItemsAction(raw: unknown): Promise<Outcome<{ items: Awaited<ReturnType<typeof stock.searchItems>> }>> {
    const input = search.safeParse(raw);
    if (!input.success) return invalid();
    return outcome("hospitality.stock.read", async () => ({ items: await stock.searchItems(input.data.q, input.data.take) }));
}

export async function searchStockProductsAction(raw: unknown): Promise<Outcome<{ products: Array<{ id: string; name: string }> }>> {
    const input = search.safeParse(raw);
    if (!input.success) return invalid();
    return outcome("hospitality.stock.read", async () => ({ products: await stock.searchProducts(input.data.q, input.data.take) }));
}

export async function importStockAction(raw: unknown): Promise<Outcome<{ added: number; updated: number }>> {
    const input = stockImportInput.safeParse(raw);
    if (!input.success) return invalid();
    return outcome("hospitality.stock.write", scoped(input.data, async (user) => stock.importItems(input.data.venueId, input.data.rows, user)));
}

export async function recordMovementAction(raw: unknown): Promise<Outcome<object>> {
    const input = movementInput.safeParse(raw);
    if (!input.success) return invalid();
    return outcome("hospitality.stock.write", scoped(input.data, async (user) => (await stock.recordMovement(input.data, user), {})));
}

export async function readMovementsAction(raw: unknown): Promise<Outcome<{ view: Awaited<ReturnType<typeof stock.readMovements>> }>> {
    const input = movementQuery.safeParse(raw);
    if (!input.success) return invalid();
    return outcome("hospitality.stock.read", async (user) => ({ view: await stock.readMovements(input.data, venueShelfWhere(await openVenueShelf(user))) }));
}

export async function setAutoSoldOutAction(raw: unknown): Promise<Outcome<object>> {
    const input = autoSoldOutInput.safeParse(raw);
    if (!input.success) return invalid();
    return outcome("hospitality.stock.write", scoped(input.data, async (user) => (await stock.setAutoSoldOut(input.data.venueId, input.data.on, user), {})));
}

export async function readRecipeAction(raw: unknown): Promise<Outcome<{ recipe: stock.RecipeView }>> {
    const input = productOnly.safeParse(raw);
    if (!input.success) return invalid();
    return outcome("hospitality.stock.read", scoped(input.data, async (user) => ({ recipe: await stock.readRecipe(input.data.productId, input.data.venueId, venueShelfWhere(await openVenueShelf(user))) })));
}

export async function saveRecipeAction(raw: unknown): Promise<Outcome<object>> {
    const input = recipeInput.safeParse(raw);
    if (!input.success) return invalid();
    return outcome("hospitality.stock.write", async (user) => (await stock.saveRecipe(input.data, user), {}));
}

export async function readRecipeCostsAction(raw: unknown): Promise<Outcome<{ view: Awaited<ReturnType<typeof stock.recipeOverview>> }>> {
    const input = venueOnly.merge(search).safeParse(raw);
    if (!input.success) return invalid();
    return outcome("hospitality.stock.read", async (user) => ({ view: await stock.recipeOverview(input.data.venueId, input.data.q, input.data.take, venueShelfWhere(await openVenueShelf(user))) }));
}

export async function readCountsAction(raw: unknown): Promise<Outcome<{ view: Awaited<ReturnType<typeof stock.readCounts>> }>> {
    const input = venueOnly.safeParse(raw);
    if (!input.success) return invalid();
    return outcome("hospitality.stock.read", async (user) => ({ view: await stock.readCounts(input.data.venueId, venueShelfWhere(await openVenueShelf(user))) }));
}

export async function startCountAction(raw: unknown): Promise<Outcome<{ id: string }>> {
    const input = countStartInput.safeParse(raw);
    if (!input.success) return invalid();
    return outcome("hospitality.stock.write", scoped(input.data, async (user) => ({ id: await stock.startCount(input.data, user) })));
}

export async function readCountAction(raw: unknown): Promise<Outcome<{ view: stock.CountView }>> {
    const input = countQuery.safeParse(raw);
    if (!input.success) return invalid();
    return outcome("hospitality.stock.read", scoped(input.data, async () => ({ view: await stock.readCount(input.data) }), { countId: input.data.id }));
}

export async function setCountedAction(raw: unknown): Promise<Outcome<object>> {
    const input = countEntryInput.safeParse(raw);
    if (!input.success) return invalid();
    return outcome("hospitality.stock.write", scoped(input.data, async () => (await stock.setCounted(input.data), {}), { countId: input.data.id }));
}

export async function findInCountAction(raw: unknown): Promise<Outcome<{ itemId: string | null }>> {
    const input = countCodeInput.safeParse(raw);
    if (!input.success) return invalid();
    return outcome("hospitality.stock.read", scoped(input.data, async () => ({ itemId: (await stock.findInCount(input.data.id, input.data.code))?.itemId ?? null }), { countId: input.data.id }));
}

export async function applyCountAction(raw: unknown): Promise<Outcome<{ value: number }>> {
    const input = idOnly.safeParse(raw);
    if (!input.success) return invalid();
    return outcome("hospitality.stock.write", scoped(input.data, async (user) => stock.applyCount(input.data.id, user), { countId: input.data.id }));
}

export async function cancelCountAction(raw: unknown): Promise<Outcome<object>> {
    const input = idOnly.safeParse(raw);
    if (!input.success) return invalid();
    return outcome("hospitality.stock.write", scoped(input.data, async (user) => (await stock.cancelCount(input.data.id, user), {}), { countId: input.data.id }));
}

export async function readSuppliersAction(raw: unknown): Promise<Outcome<Awaited<ReturnType<typeof purchasing.readSuppliers>>>> {
    const input = supplierQuery.safeParse(raw);
    if (!input.success) return invalid();
    return outcome("hospitality.stock.read", async () => purchasing.readSuppliers(input.data.q, input.data.take));
}

export async function saveSupplierAction(raw: unknown): Promise<Outcome<{ id: string }>> {
    const input = supplierInput.safeParse(raw);
    if (!input.success) return invalid();
    return outcome("hospitality.stock.write", async () => ({ id: await purchasing.saveSupplier(input.data) }));
}

export async function archiveSupplierAction(raw: unknown): Promise<Outcome<object>> {
    const input = idOnly.safeParse(raw);
    if (!input.success) return invalid();
    return outcome("hospitality.stock.write", async () => (await purchasing.archiveSupplier(input.data.id), {}));
}

export async function readPurchasesAction(raw: unknown): Promise<Outcome<{ view: Awaited<ReturnType<typeof purchasing.readPurchases>> }>> {
    const input = purchaseQuery.safeParse(raw);
    if (!input.success) return invalid();
    return outcome("hospitality.stock.read", async (user) => ({ view: await purchasing.readPurchases(input.data.venueId, input.data.status, input.data.take, venueShelfWhere(await openVenueShelf(user))) }));
}

export async function readPurchaseAction(raw: unknown): Promise<Outcome<{ order: purchasing.PurchaseView }>> {
    const input = idOnly.safeParse(raw);
    if (!input.success) return invalid();
    return outcome("hospitality.stock.read", scoped(input.data, async () => ({ order: await purchasing.readPurchase(input.data.id) }), { purchaseId: input.data.id }));
}

export async function savePurchaseAction(raw: unknown): Promise<Outcome<{ id: string }>> {
    const input = purchaseInput.safeParse(raw);
    if (!input.success) return invalid();
    return outcome("hospitality.stock.write", scoped(input.data, async (user) => ({ id: await purchasing.savePurchase(input.data, user) }), { purchaseId: input.data.id }));
}

export async function setPurchaseStatusAction(raw: unknown): Promise<Outcome<object>> {
    const input = purchaseStatusInput.safeParse(raw);
    if (!input.success) return invalid();
    return outcome("hospitality.stock.write", scoped(input.data, async (user) => (await purchasing.setPurchaseStatus(input.data.id, input.data.status, input.data.version, user), {}), { purchaseId: input.data.id }));
}

export async function receivePurchaseAction(raw: unknown): Promise<Outcome<{ status: string }>> {
    const input = receiveInput.safeParse(raw);
    if (!input.success) return invalid();
    return outcome("hospitality.stock.write", scoped(input.data, async (user) => purchasing.receivePurchase(input.data, user), { purchaseId: input.data.id }));
}

export async function suggestPurchasesAction(raw: unknown): Promise<Outcome<{ created: string[]; noSupplier: number }>> {
    const input = suggestInput.safeParse(raw);
    if (!input.success) return invalid();
    return outcome("hospitality.stock.read", scoped(input.data, async (user) => purchasing.suggestPurchases(input.data.venueId, input.data.ids, user)));
}

export async function readStockReportAction(raw: unknown): Promise<Outcome<{ report: StockReport | null }>> {
    const input = stockReportInput.safeParse(raw);
    if (!input.success) return invalid();
    return outcome("hospitality.stock.read", scoped(input.data, async () => ({ report: await readStockReport(input.data) })));
}
