"use server";

/**
 * Everything the menu screens ask the server. Each action validates its input
 * before any work; reading the menu needs `hospitality.use` (a waiter), every
 * change needs `hospitality.manage`.
 */

import { z } from "zod";
import * as catalog from "../lib/catalog";
import * as bulk from "../lib/catalog-bulk";
import * as tools from "../lib/catalog-tools";
import * as transfer from "../lib/menu-transfer";
import { bundleFileName, menuBundleSchema } from "../model/menu-bundle";
import { ownVenue } from "../lib/audit";
import { openVenueShelf, venueOnShelf } from "../lib/shelf";
import { hospitalityT } from "../lib/i18n";
import { invalid, outcome, type Outcome } from "../lib/outcome";
import { scoped } from "../lib/reach";
import {
    availabilityInput,
    bulkEditInput,
    bulkPriceApplyInput,
    bulkPriceInput,
    categoryDeleteInput,
    categoryInput,
    categoryOrderInput,
    duplicateProductInput,
    idInput,
    COUNTRY,
    importApplyInput,
    importInput,
    mappingQuery,
    modifierSetInput,
    optionSoldOutInput,
    productOrderInput,
    productSaveInput,
    undoChangeInput,
    venueInput
} from "../model/schemas";
import type { ImportReport } from "../model/catalog-import";

const venueQuery = z.object({ venueId: z.string().uuid().nullable() });

export async function readMenuAction(raw: unknown): Promise<Outcome<{ menu: catalog.MenuView }>> {
    const input = venueQuery.safeParse(raw);
    if (!input.success) return invalid();
    return outcome("hospitality.menu.read", async (user) => {
        const venueId = user.device ? (input.data.venueId ?? user.venueId ?? null) : input.data.venueId;
        if (user.device) ownVenue(user, venueId);
        return { menu: await catalog.readMenu(venueId, await openVenueShelf(user)) };
    }, "menu");
}

export async function saveVenueAction(raw: unknown): Promise<Outcome<{ id: string }>> {
    const input = venueInput.safeParse(raw);
    if (!input.success) return invalid();
    return outcome("hospitality.settings.write", scoped(input.data, async (user) => ({ id: await catalog.saveVenue(input.data, user) }), { venueId: input.data.id }));
}

/** Another venue: a manager names it and picks its country; the rest is that country's preset. */
const newVenueInput = z.object({
    name: z.string().trim().min(1).max(80),
    country: z.string().trim().toUpperCase().regex(COUNTRY).default("")
});

export async function createVenueAction(raw: unknown): Promise<Outcome<{ id: string }>> {
    const input = newVenueInput.safeParse(raw);
    if (!input.success) return invalid();
    return outcome("hospitality.settings.write", async (user) => {
        const t = await hospitalityT();
        return { id: await catalog.createVenue({ ...input.data, room: t("setup.sampleRoom") }, user) };
    });
}

export async function saveCategoryAction(raw: unknown): Promise<Outcome<{ id: string }>> {
    const input = categoryInput.safeParse(raw);
    if (!input.success) return invalid();
    return outcome("hospitality.menu.write", async (user) => ({ id: await catalog.saveCategory(input.data, user.id) }));
}

export async function deleteCategoryAction(raw: unknown): Promise<Outcome<object>> {
    const input = categoryDeleteInput.safeParse(raw);
    if (!input.success) return invalid();
    return outcome("hospitality.menu.write", async (user) => (await catalog.deleteCategory(input.data.id, user.id, input.data.withProducts), {}));
}

export async function saveProductAction(raw: unknown): Promise<Outcome<{ id: string }>> {
    const input = productSaveInput.safeParse(raw);
    if (!input.success) return invalid();
    return outcome("hospitality.menu.write", async (user) => ({ id: await catalog.saveProduct(input.data, user.id) }));
}

/** A product copied as a new one, next to it, to change what differs. */
export async function duplicateProductAction(raw: unknown): Promise<Outcome<{ id: string }>> {
    const input = duplicateProductInput.safeParse(raw);
    if (!input.success) return invalid();
    return outcome("hospitality.menu.write", async (user) => ({ id: await catalog.duplicateProduct(input.data.id, input.data.name, user.id) }));
}

/** The categories in a new order: the menu, the order screen and the guest menu show them so. */
export async function orderCategoriesAction(raw: unknown): Promise<Outcome<object>> {
    const input = categoryOrderInput.safeParse(raw);
    if (!input.success) return invalid();
    return outcome("hospitality.menu.write", async (user) => (await catalog.orderCategories(input.data.ids, user.id), {}));
}

/** A category's products in a new order, and whether the order screen keeps it or puts best sellers first. */
export async function orderProductsAction(raw: unknown): Promise<Outcome<object>> {
    const input = productOrderInput.safeParse(raw);
    if (!input.success) return invalid();
    return outcome("hospitality.menu.write", async (user) => (await catalog.orderProducts(input.data.categoryId, input.data.ids, input.data.handOrdered, user.id), {}));
}

export async function deleteProductAction(raw: unknown): Promise<Outcome<object>> {
    const input = idInput.safeParse(raw);
    if (!input.success) return invalid();
    return outcome("hospitality.menu.write", async (user) => (await catalog.deleteProduct(input.data.id, user.id), {}));
}

/** Sold out / back on. A waiter may do it: the kitchen runs out mid-service. */
export async function setAvailabilityAction(raw: unknown): Promise<Outcome<object>> {
    const input = availabilityInput.safeParse(raw);
    if (!input.success) return invalid();
    const { productId, venueId, available } = input.data;
    const work = async (user: { id: string }) => (await catalog.setAvailability(productId, venueId, available, user.id), {});
    return venueId ? outcome("hospitality.menu.availability", scoped(input.data, work), "menu") : outcome("hospitality.menu.write", work);
}

export async function bulkPriceAction(raw: unknown): Promise<Outcome<{ changed: number }>> {
    const input = bulkPriceInput.safeParse(raw);
    if (!input.success) return invalid();
    return outcome("hospitality.menu.write", async (user) => ({ changed: await catalog.bulkPrice(input.data, user) }));
}

/** A bulk price change as previewed: refused when a price moved since, recorded so it can be undone. */
export async function applyBulkPriceAction(raw: unknown): Promise<Outcome<{ changed: number; changeId: string | null }>> {
    const input = bulkPriceApplyInput.safeParse(raw);
    if (!input.success) return invalid();
    return outcome("hospitality.menu.write", (user) => catalog.applyBulkPrice(input.data, user));
}

/** One change to several products picked on the menu, recorded so it can be undone. */
export async function bulkEditAction(raw: unknown): Promise<Outcome<{ changed: number; changeId: string }>> {
    const input = bulkEditInput.safeParse(raw);
    if (!input.success) return invalid();
    return outcome("hospitality.menu.write", scoped(input.data, (user) => bulk.applyBulkEdit(input.data, user)));
}

export async function undoBulkEditAction(raw: unknown): Promise<Outcome<{ reverted: number }>> {
    const input = undoChangeInput.safeParse(raw);
    if (!input.success) return invalid();
    return outcome("hospitality.menu.write", (user) => bulk.undoBulkEdit(input.data.changeId, user));
}

export async function lastPriceChangeAction(): Promise<Outcome<{ last: catalog.PriceChangeView | null }>> {
    return outcome("hospitality.menu.write", async () => ({ last: await catalog.lastPriceChange() }));
}

export async function undoPriceChangeAction(raw: unknown): Promise<Outcome<{ reverted: number; kept: number }>> {
    const input = undoChangeInput.safeParse(raw);
    if (!input.success) return invalid();
    return outcome("hospitality.menu.write", (user) => catalog.undoPriceChange(input.data.changeId, user));
}

/** The column match kept for a spreadsheet layout, if one was used before. */
export async function readImportMappingAction(raw: unknown): Promise<Outcome<{ columns: Record<string, number | null> | null }>> {
    const input = mappingQuery.safeParse(raw);
    if (!input.success) return invalid();
    return outcome("hospitality.menu.write", async () => ({ columns: await catalog.readImportMapping(input.data.key) }));
}

/** A reviewed import: every row checked again, written in one transaction, reported row by row. */
export async function applyImportAction(raw: unknown): Promise<Outcome<{ report: ImportReport }>> {
    const input = importApplyInput.safeParse(raw);
    if (!input.success) return invalid();
    return outcome("hospitality.menu.write", async (user) => ({ report: await catalog.applyImport(input.data, user) }));
}

export async function importCatalogAction(
    raw: unknown
): Promise<Outcome<{ created: number; updated: number; skipped: Array<{ row: number; reason: string }> }>> {
    const input = importInput.safeParse(raw);
    if (!input.success) return invalid();
    return outcome("hospitality.menu.write", (user) => catalog.importCatalog(input.data.csv, user));
}

export async function exportCatalogAction(): Promise<Outcome<{ csv: string }>> {
    return outcome("hospitality.menu.write", async (user) => ({ csv: await catalog.exportCatalog(await openVenueShelf(user)) }));
}

/** `empty`: the venue and its floor without the sample menu, for an owner who types their own. */
const seedInput = z.object({ country: z.string().trim().toUpperCase().regex(COUNTRY).default(""), empty: z.boolean().default(false) });

/**
 * First run: a venue, a sample menu and a room of tables, in the reader's
 * language, with the currency and tax classes of the country the screen detected.
 */
export async function seedSampleAction(raw?: unknown): Promise<Outcome<object>> {
    const input = seedInput.safeParse(raw ?? {});
    if (!input.success) return invalid();
    return outcome("hospitality.menu.write", async (user) => {
        const t = await hospitalityT();
        await catalog.seedSample(
            { venue: t("setup.sampleVenue"), room: t("setup.sampleRoom"), sample: t("setup.sampleCsv") },
            input.data.country,
            user,
            input.data.empty
        );
        return {};
    });
}

/** The areas an option can have a price of its own in, for the product dialog. */
export async function readOptionAreasAction(): Promise<Outcome<{ areas: Array<{ id: string; name: string; venueId: string }> }>> {
    return outcome("hospitality.menu.write", async () => ({ areas: await catalog.readOptionAreas() }));
}

/** Saves a shared option group set ("Burger extras"); every product using it takes the change. */
export async function saveModifierSetAction(raw: unknown): Promise<Outcome<{ id: string }>> {
    const input = modifierSetInput.safeParse(raw);
    if (!input.success) return invalid();
    return outcome("hospitality.menu.write", async (user) => ({ id: await catalog.saveModifierSet(input.data, user.id) }));
}

/** Deletes a shared set; the products that used it keep their own options. */
export async function deleteModifierSetAction(raw: unknown): Promise<Outcome<object>> {
    const input = idInput.safeParse(raw);
    if (!input.success) return invalid();
    return outcome("hospitality.menu.write", async (user) => (await catalog.deleteModifierSet(input.data.id, user.id), {}));
}

/** An option sold out ("86") at a venue, or back: from the till, like a product's. */
export async function setOptionSoldOutAction(raw: unknown): Promise<Outcome<object>> {
    const input = optionSoldOutInput.safeParse(raw);
    if (!input.success) return invalid();
    const { venueId, optionId, soldOut } = input.data;
    return outcome("hospitality.menu.availability", scoped(input.data, async (user) => {
        if (user.device) ownVenue(user, venueId);
        await catalog.setOptionSoldOut(venueId, optionId, soldOut, user.id);
        return {};
    }), "menu");
}

const mergeInput = z.object({ keepId: z.string().uuid(), dropId: z.string().uuid() });

/** Merges a duplicate the person reviewed into the product they keep. Never run without being asked. */
export async function mergeProductsAction(raw: unknown): Promise<Outcome<object>> {
    const input = mergeInput.safeParse(raw);
    if (!input.success) return invalid();
    return outcome("hospitality.menu.write", async (user) => (await tools.mergeProducts(input.data.keepId, input.data.dropId, user), {}));
}

const venuePair = z.object({ sourceId: z.string().uuid(), targetId: z.string().uuid() });
const copyRow = z.object({
    productId: z.string().uuid(),
    name: z.string().max(200),
    fromPrice: z.number().int().min(0).nullable(),
    toPrice: z.number().int().min(0).nullable(),
    fromAvailable: z.boolean(),
    toAvailable: z.boolean()
});

/** What copying one venue's own prices and sold-out marks to another would change. */
export async function previewVenueCopyAction(raw: unknown): Promise<Outcome<{ rows: tools.VenueCopyRow[] }>> {
    const input = venuePair.safeParse(raw);
    if (!input.success) return invalid();
    return outcome("hospitality.menu.write", scoped(input.data, async () => ({ rows: await tools.previewVenueCopy(input.data.sourceId, input.data.targetId) }), { venueId: [input.data.sourceId, input.data.targetId] }));
}

export async function applyVenueCopyAction(raw: unknown): Promise<Outcome<{ changed: number; changeId: string | null }>> {
    const input = venuePair.extend({ seen: z.array(copyRow).max(10_000) }).safeParse(raw);
    if (!input.success) return invalid();
    return outcome("hospitality.menu.write", scoped(input.data, (user) => tools.applyVenueCopy(input.data.sourceId, input.data.targetId, input.data.seen, user), { venueId: [input.data.sourceId, input.data.targetId] }));
}

export async function undoVenueCopyAction(raw: unknown): Promise<Outcome<{ reverted: number }>> {
    const input = undoChangeInput.safeParse(raw);
    if (!input.success) return invalid();
    return outcome("hospitality.menu.write", (user) => tools.undoVenueCopy(input.data.changeId, user));
}

const destination = z.object({ venueId: z.string().uuid(), areaId: z.string().uuid().nullable() });
const importChoices = z.record(z.string().uuid(), z.enum(["add", "skip", "price"])).refine((c) => Object.keys(c).length <= 5000);

/** Everything a venue sells, as a menu file another venue imports. */
export async function exportMenuAction(raw: unknown): Promise<Outcome<{ bundle: z.infer<typeof menuBundleSchema>; left: number; fileName: string }>> {
    const input = z.object({ venueId: z.string().uuid() }).safeParse(raw);
    if (!input.success) return invalid();
    return outcome("hospitality.menu.write", async (user) => {
        await venueOnShelf(user, input.data.venueId);
        const { bundle, left } = await transfer.exportVenueMenu(input.data.venueId);
        return { bundle, left, fileName: bundleFileName(bundle.venue, new Date()) };
    });
}

/** What importing a menu file into a venue would do, item by item. */
export async function previewMenuImportAction(raw: unknown): Promise<Outcome<transfer.ImportPreview>> {
    const input = destination.extend({ bundle: menuBundleSchema }).safeParse(raw);
    if (!input.success) return invalid();
    const { bundle, ...dest } = input.data;
    return outcome("hospitality.menu.write", async (user) => (await venueOnShelf(user, dest.venueId), transfer.previewMenuImport(bundle, dest)));
}

export async function applyMenuImportAction(raw: unknown): Promise<Outcome<transfer.ImportOutcome>> {
    const input = destination.extend({ bundle: menuBundleSchema, signature: z.string().max(1_000_000), choices: importChoices }).safeParse(raw);
    if (!input.success) return invalid();
    const { bundle, signature, choices, ...dest } = input.data;
    return outcome("hospitality.menu.write", async (user) => (await venueOnShelf(user, dest.venueId), transfer.applyMenuImport(bundle, dest, signature, choices, user)));
}

export async function undoMenuImportAction(raw: unknown): Promise<Outcome<{ removed: number; kept: number }>> {
    const input = undoChangeInput.safeParse(raw);
    if (!input.success) return invalid();
    return outcome("hospitality.menu.write", (user) => transfer.undoMenuImport(input.data.changeId, user));
}
