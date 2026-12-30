/**
 * The menu, stock items and suppliers belong to a shelf: one organization can
 * neither list, read, change nor delete another's through the server actions or
 * the MCP search, a venue with no organization sees none of them, and a venue
 * that changes organization brings its menu with it.
 */

import type { MemoryStore } from "../helpers/memory-prisma";
import { join } from "node:path";
import { readdirSync, readFileSync } from "node:fs";
import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({ store: { tables: {}, seq: 0 } as MemoryStore, user: "ann" }));
/** Who has which organization open; "leo" works on the personal shelf. */
const shelves: Record<string, string | null> = { ann: "org-a", bob: "org-b", leo: null };

vi.mock("@polaris/db", async () => {
    const { memoryPrisma } = await import("../helpers/memory-prisma");
    return memoryPrisma(state.store);
});
vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => undefined }) }));
vi.mock("@polaris-app/hospitality/src/lib/i18n", () => ({ hospitalityT: async () => (key: string) => key }));
vi.mock("@polaris-app/hospitality/src/lib/live", () => ({ publishHospitalityChange: vi.fn() }));
const printer = vi.hoisted(() => ({ removePrinter: vi.fn(async () => undefined) }));
vi.mock("@polaris/app-host", () => ({
    host: {
        receiptPrinters: {
            listPrinters: async (owner?: { orgId: string | null }) =>
                !owner || owner.orgId === "org-b" ? [{ id: "00000000-0000-4000-9000-000000000051", name: "B kitchen", transport: "lan", address: "192.0.2.10" }] : [],
            removePrinter: printer.removePrinter
        },
        session: { requirePermission: async () => ({ id: state.user, name: state.user, isAdmin: false }) },
        workspaceScope: {
            currentShelf: async (id: string) => ({ orgId: shelves[id] ?? null, orgName: shelves[id] ?? "" }),
            orgAccess: async (user: { id: string }, orgId: string) => (shelves[user.id] === orgId ? { permissions: ["hospitality.manage"] } : null),
            activeAccount: async (id: string) => ({ id, name: id, isAdmin: false })
        }
    }
}));

const catalog = await import("@polaris-app/hospitality/src/actions/catalog");
const stock = await import("@polaris-app/hospitality/src/actions/stock");
const { hospitalityMcpSearch } = await import("@polaris-app/hospitality/src/lib/mcp-search");
const till = await import("@polaris-app/hospitality/src/actions/till");
const { ledgerItems } = await import("@polaris-app/hospitality/src/lib/stock");
const { carryCatalog } = await import("@polaris-app/hospitality/src/lib/catalog-carry");
const { prisma, OWNED_MODELS } = await import("@polaris-app/hospitality/src/lib/catalog-owner");

const id = (n: number) => `00000000-0000-4000-9000-${String(n).padStart(12, "0")}`;
const [venueA, venueB, venueL] = [id(1), id(2), id(3)];
const [catA, catB, productA, productB, itemA, itemB, supplierB] = [id(11), id(12), id(21), id(22), id(31), id(32), id(41)];
const rows = (table: string) => state.store.tables[table] ?? [];
const row = (table: string, key: string) => rows(table).find((r) => r.id === key);

function seed() {
    const product = (key: string, categoryId: string, name: string, orgId: string) => ({ id: key, categoryId, name, orgId, price: 500, taxRateBp: 1000, allergens: [], modifierSets: [], areaId: null, available: true, position: 1, description: "", upsellId: null, setMenu: null });
    const venue = (key: string, orgId: string | null) => ({ id: key, name: key, orgId, archivedAt: null, soldOutOptions: [], position: 0 });
    const item = (key: string, name: string, orgId: string, supplierId: string | null) => ({ id: key, name, unit: "g", sku: null, orgId, productId: null, supplierId, archivedAt: null });
    const category = (key: string, name: string, orgId: string) => ({ id: key, name, station: "kitchen", orgId, modifierSets: [] });
    state.store.tables = {
        venue: [venue(venueA, "org-a"), venue(venueB, "org-b"), venue(venueL, null)],
        category: [category(catA, "A food", "org-a"), category(catB, "B food", "org-b")],
        product: [product(productA, catA, "A dish", "org-a"), product(productB, catB, "B dish", "org-b")],
        stock: [item(itemA, "A flour", "org-a", null), item(itemB, "B flour", "org-b", supplierB)],
        supplier: [{ id: supplierB, name: "B wholesale", taxId: "", orgId: "org-b", archivedAt: null }]
    };
}

/** Everything of organization B, as stored. */
const theirs = () => JSON.stringify(["category", "product", "stock", "supplier"].map((t) => rows(t).filter((r) => r.orgId === "org-b")));

describe("hospitality catalog tenancy", () => {
    beforeEach(() => {
        seed();
        state.user = "ann";
    });

    it.each([["ann"], ["leo"]])("never lists organization B's catalog to %s, even naming its venue", async (user) => {
        state.user = user;
        for (const venueId of [null, venueB]) {
            const read = JSON.stringify(await catalog.readMenuAction({ venueId }));
            expect(read).not.toContain("B dish");
            expect(read).not.toContain("B food");
        }
        const items = await stock.searchStockItemsAction({});
        const suppliers = await stock.readSuppliersAction({ q: "", take: 50 });
        const products = await stock.searchStockProductsAction({});
        for (const answer of [items, suppliers, products]) expect(answer).toMatchObject({ ok: true });
        expect(JSON.stringify([items, suppliers, products])).not.toMatch(/B (dish|flour|wholesale)/);
    });

    it("shows a venue with no organization no organization's catalog", async () => {
        const read = await catalog.readMenuAction({ venueId: venueL });
        expect(read).toMatchObject({ ok: true, menu: { categories: [], products: [] } });
    });

    it("lets nothing of organization B be changed or deleted by its id", async () => {
        const before = theirs();
        await catalog.deleteProductAction({ id: productB });
        await catalog.deleteCategoryAction({ id: catB, withProducts: true });
        await catalog.duplicateProductAction({ id: productB, name: "copy" });
        await catalog.setAvailabilityAction({ productId: productB, venueId: null, available: false });
        await catalog.setAvailabilityAction({ productId: productB, venueId: venueA, available: false });
        await stock.archiveStockItemAction({ id: itemB });
        await stock.archiveSupplierAction({ id: supplierB });
        await stock.saveSupplierAction({ id: supplierB, name: "taken over" });
        expect(theirs()).toBe(before);
        expect(rows("override")).toEqual([]);
        expect(await stock.readRecipeAction({ productId: productB, venueId: null })).toMatchObject({ ok: false });
    });

    it("lets nobody remove the printer only organization B's venue prints to", async () => {
        row("venue", venueB)!.printers = { till: "00000000-0000-4000-9000-000000000051" };
        expect(await till.removePrinterAction({ venueId: venueA, printerId: "00000000-0000-4000-9000-000000000051" })).toMatchObject({ ok: false, error: "print.printerGone" });
        expect(printer.removePrinter).not.toHaveBeenCalled();
        state.user = "bob";
        expect(await till.removePrinterAction({ venueId: venueB, printerId: "00000000-0000-4000-9000-000000000051" })).toMatchObject({ ok: true });
    });

    it("answers an MCP search with the caller's own products only", async () => {
        const found = JSON.stringify(await hospitalityMcpSearch["hospitality.products"]!("", { userId: "ann" }, 10));
        expect(found).toContain("A dish");
        expect(found).not.toContain("B dish");
    });

    it("moves the menu with a venue that leaves no other venue behind", async () => {
        await carryCatalog(prisma as never, venueB, "org-b", "org-a");
        expect(row("product", productB)?.orgId).toBe("org-a");
        expect(row("category", catB)?.orgId).toBe("org-a");
        expect(row("stock", itemB)?.orgId).toBe("org-a");
        expect(row("supplier", supplierB)?.orgId).toBe("org-a");
    });

    it("copies the menu for a venue that moves while others stay, and repoints what it keeps", async () => {
        const other = id(4);
        rows("venue").push({ id: other, orgId: "org-b" });
        state.store.tables.override = [{ venueId: venueB, productId: productB, price: 700 }, { venueId: other, productId: productB, price: 900 }];
        state.store.tables.level = [{ venueId: venueB, itemId: itemB }, { venueId: other, itemId: itemB }];
        await carryCatalog(prisma as never, venueB, "org-b", "org-a");

        expect(row("product", productB)?.orgId).toBe("org-b");
        const copy = rows("product").find((p) => p.orgId === "org-a" && p.name === "B dish")!;
        const category = rows("category").find((c) => c.orgId === "org-a" && c.name === "B food")!;
        expect(copy.categoryId).toBe(category.id);
        expect(rows("override").map((o) => o.productId)).toEqual([copy.id, productB]);
        const item = rows("stock").find((i) => i.orgId === "org-a" && i.name === "B flour")!;
        expect(rows("level").map((l) => l.itemId)).toEqual([item.id, itemB]);
        const supplier = rows("supplier").find((s) => s.orgId === "org-a")!;
        expect(item.supplierId).toBe(supplier.id);

        // Back and forth matches what is there instead of filling the menu with duplicates.
        const bravas = () => rows("product").filter((p) => p.name === "B dish").length;
        const count = bravas();
        await carryCatalog(prisma as never, venueB, "org-a", "org-b");
        await carryCatalog(prisma as never, venueB, "org-b", "org-a");
        expect(bravas()).toBe(count);
    });

    it("names a ledger's items from the venue's own catalog only", async () => {
        const found = await ledgerItems(venueB, [itemA, itemB]);
        expect(found.get(itemB)).toMatchObject({ name: "B flour", unit: "g" });
        // History naming another organization's item keeps its unit and never its name.
        expect(found.get(itemA)).toMatchObject({ name: "", unit: "g" });
    });

    it("repoints a moving venue's buffet and combo slots at its own copies", async () => {
        const [buffetId, promoId] = [id(23), id(61)];
        rows("venue").push({ id: id(4), orgId: "org-b" });
        rows("product").push({ ...row("product", productB)!, id: buffetId, name: "B buffet", buffet: { productIds: [productB], categoryIds: [catB] } });
        state.store.tables.promotion = [{ id: promoId, venueId: venueB, productIds: [], categoryIds: [], slots: [{ productIds: [productB], categoryIds: [catB] }] }];
        await carryCatalog(prisma as never, venueB, "org-b", "org-a");

        const copy = (table: string, name: string) => rows(table).find((r) => r.orgId === "org-a" && r.name === name)!;
        const named = { productIds: [copy("product", "B dish").id], categoryIds: [copy("category", "B food").id] };
        expect(copy("product", "B buffet").buffet).toEqual(named);
        expect(row("promotion", promoId)?.slots).toEqual([named]);
        // The venue staying behind keeps naming its own rows.
        expect(row("product", buffetId)?.buffet).toEqual({ productIds: [productB], categoryIds: [catB] });
    });

    it("takes a moving venue's printers along, copying one a venue staying behind also names", async () => {
        const [own, shared] = [id(51), id(52)];
        const printer = (key: string, name: string) => ({ id: key, name, transport: "lan", address: "192.0.2.10", holder: null, orgId: "org-b" });
        rows("venue").push({ id: id(4), orgId: "org-b", printers: { till: shared } });
        row("venue", venueB)!.printers = { till: own, backup: { [own]: shared } };
        state.store.tables.printer = [printer(own, "Own"), printer(shared, "Shared")];
        await carryCatalog(prisma as never, venueB, "org-b", "org-a");

        const copy = rows("printer").find((p) => p.orgId === "org-a" && p.name === "Shared")!;
        expect(row("printer", own)?.orgId).toBe("org-a");
        expect(row("printer", shared)?.orgId).toBe("org-b");
        expect(row("venue", venueB)?.printers).toEqual({ till: own, backup: { [own]: copy.id } });
        expect(row("venue", id(4))?.printers).toEqual({ till: shared });
    });

    it("never reads another shelf's saved column match, whatever key is asked for", async () => {
        state.store.tables.mapping = [{ key: "org-b|csv:abc", columns: { name: 1 } }, { key: "csv:abc", columns: { name: 2 } }];
        for (const key of ["csv:abc", "org-b|csv:abc"]) expect(await catalog.readImportMappingAction({ key })).toEqual({ ok: true, columns: null });
        state.user = "bob";
        expect(await catalog.readImportMappingAction({ key: "csv:abc" })).toEqual({ ok: true, columns: { name: 1 } });
    });

    // A query on an owned table through the plain client would see every organization's rows.
    it("holds every file that queries an owned table to the owner-scoped client", () => {
        const src = join(__dirname, "../../../../hospitality/src");
        const owned = new RegExp(`\\.(${OWNED_MODELS.join("|")})\\.`);
        const unscoped = (readdirSync(src, { recursive: true }) as string[])
            .filter((file) => file.endsWith(".ts") && !file.endsWith("catalog-owner.ts"))
            .filter((file) => {
                const source = readFileSync(join(src, file), "utf8");
                return owned.test(source) && !/import \{[^}]*\bprisma\b[^}]*\} from "[./]+[\w/]*catalog-owner"/.test(source) && !file.endsWith("catalog-carry.ts");
            });
        expect(unscoped).toEqual([]);
    });
});
