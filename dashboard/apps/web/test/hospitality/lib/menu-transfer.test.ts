/**
 * Items between venues (owner, 2026-12-07, item 16): one venue's items, with
 * their categories, option groups and prices, exported and imported into
 * another venue after a preview; the same item is never written twice, a menu
 * that changed since the preview refuses the import, and Undo takes it back
 * once - leaving an item that was sold since.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const id = (n: number) => `0196f1d2-0000-7000-8000-${String(n).padStart(12, "0")}`;
const SUR = id(1);
const NORTE = id(2);
const DRINKS = id(10);
const SAUCES = id(11);
const CANA = id(20);
const BURGER = id(21);
const COMBO = id(22);
const TERRACE = id(30);

class Refusal extends Error {
    constructor(readonly key: string) {
        super(key);
    }
}

type Row = Record<string, unknown> & { id?: string };

const db = vi.hoisted(() => ({
    tables: {} as Record<string, Row[]>,
    seq: 0,
    publish: vi.fn()
}));

vi.mock("@polaris/db", async () => (await import("../helpers/memory-prisma")).memoryPrisma(db));
vi.mock("@polaris-app/hospitality/src/lib/outcome", () => ({ HospitalityRefusal: Refusal }));
vi.mock("@polaris-app/hospitality/src/lib/live", () => ({ publishHospitalityChange: db.publish }));
vi.mock("@polaris-app/hospitality/src/lib/catalog", () => ({
    readCategoryIcon: (raw: string | null) => raw || "utensils",
    refuseOfferedDishes: vi.fn(async () => {
        throw new Refusal("menu.offeredInSet");
    })
}));

const transfer = await import("@polaris-app/hospitality/src/lib/menu-transfer");

const actor = { id: "user-1", name: "Ana", device: false } as never;
const product = (over: Row) => ({
    description: "",
    taxRateBp: 1000,
    taxClass: null,
    allergens: [],
    imageUrl: null,
    sku: null,
    station: null,
    modifiers: [],
    available: true,
    schedule: null,
    translations: null,
    setMenu: null,
    openPrice: false,
    buffet: null,
    dayPrices: null,
    upsellId: null,
    modifierSets: [],
    areaId: null,
    position: 0,
    createdAt: new Date(0),
    updatedAt: new Date(0),
    ...over
});

beforeEach(() => {
    db.seq = 0;
    db.tables = {
        venue: [
            { id: SUR, name: "Bar Sur", currency: "EUR", archivedAt: null },
            { id: NORTE, name: "Bar Norte", currency: "EUR", archivedAt: null }
        ],
        area: [{ id: TERRACE, venueId: SUR }],
        category: [{ id: DRINKS, name: "Bebidas", color: "sky", icon: "beer", station: "bar", imageUrl: null, translations: null, schedule: null, position: 0, createdAt: new Date(0) }],
        set: [{ id: SAUCES, name: "Salsas", groups: [{ id: "g", name: "Salsa", min: 0, max: 1, options: [{ id: "o", name: "Alioli", price: 0 }] }], position: 0 }],
        product: [
            product({ id: CANA, categoryId: DRINKS, name: "Caña", price: 250 }),
            // The terrace's own burger: Bar Sur sells it, Bar Norte does not.
            product({ id: BURGER, categoryId: DRINKS, name: "Burger", price: 1200, areaId: TERRACE, modifierSets: [SAUCES] }),
            product({
                id: COMBO,
                categoryId: DRINKS,
                name: "Menú burger",
                price: 1500,
                areaId: TERRACE,
                setMenu: { courses: [{ id: "main", name: "Principal", course: 1, picks: 1, required: true, options: [{ productId: BURGER, supplement: 0 }] }] }
            })
        ],
        override: [{ venueId: SUR, productId: CANA, price: 280, available: true }],
        line: [],
        change: []
    };
});

describe("exporting a venue's items", () => {
    it("carries what the venue sells at its own price, with categories and option groups, and nothing another venue's area sells", async () => {
        const { bundle: sur, left } = await transfer.exportVenueMenu(SUR);
        expect(left).toBe(0);
        expect(sur.products.map((p) => [p.name, p.price])).toEqual([["Caña", 280], ["Burger", 1200], ["Menú burger", 1500]]);
        expect(sur.categories.map((c) => [c.name, c.icon])).toEqual([["Bebidas", "beer"]]);
        expect(sur.modifierSets.map((s) => s.name)).toEqual(["Salsas"]);
        const { bundle: norte } = await transfer.exportVenueMenu(NORTE);
        expect(norte.products.map((p) => [p.name, p.price])).toEqual([["Caña", 250]]);
    });

    it("leaves out, and counts, an item stored before a limit it now breaks, instead of failing the whole file", async () => {
        const group = (n: number) => ({ id: `g${n}`, name: `Group ${n}`, min: 0, max: 1, options: [{ id: `o${n}`, name: "Option", price: 0 }] });
        db.tables.product!.push(product({ id: id(41), categoryId: DRINKS, name: "Old burger", price: 900, modifiers: Array.from({ length: 11 }, (_, i) => group(i)) }));
        const { bundle, left } = await transfer.exportVenueMenu(NORTE);
        expect(left).toBe(1);
        expect(bundle.products.map((p) => p.name)).toEqual(["Caña"]);
    });

    it("refuses a venue that is gone", async () => {
        await expect(transfer.exportVenueMenu(id(99))).rejects.toMatchObject({ key: "menuTransfer.venueGone" });
    });
});

describe("importing into another venue", () => {
    it("adds what the venue lacks, skips what it has, keeps the set menu on the new dish, and Undo takes it back once", async () => {
        const { bundle: file } = await transfer.exportVenueMenu(SUR);
        const dest = { venueId: NORTE, areaId: null };
        const preview = await transfer.previewMenuImport(file, dest);
        expect(preview.plan.items.map((i) => [i.name, i.status, i.action])).toEqual([
            ["Caña", "same", "skip"],
            ["Burger", "new", "add"],
            ["Menú burger", "new", "add"]
        ]);
        const done = await transfer.applyMenuImport(file, dest, preview.signature, { [CANA]: "price" }, actor);
        expect(done).toMatchObject({ added: 2, repriced: 1, skipped: 0 });
        const added = db.tables.product!.filter((p) => p.id !== CANA && p.id !== BURGER && p.id !== COMBO);
        const burger = added.find((p) => p.name === "Burger")!;
        const combo = added.find((p) => p.name === "Menú burger")!;
        expect(burger.modifierSets).toEqual([SAUCES]);
        expect((combo.setMenu as { courses: { options: { productId: string }[] }[] }).courses[0]!.options[0]!.productId).toBe(burger.id);
        expect(db.tables.override!.find((o) => o.venueId === NORTE)).toMatchObject({ productId: CANA, price: 280 });
        // Nothing to do twice: the same file again finds every item already here.
        const again = await transfer.previewMenuImport(file, dest);
        expect(again.plan.items.every((i) => i.status === "same")).toBe(true);

        const undone = await transfer.undoMenuImport(done.changeId!, actor);
        expect(undone).toEqual({ removed: 2, kept: 0 });
        expect(db.tables.product!.map((p) => p.id)).toEqual([CANA, BURGER, COMBO]);
        expect(db.tables.override!.filter((o) => o.venueId === NORTE)).toEqual([]);
        await expect(transfer.undoMenuImport(done.changeId!, actor)).rejects.toMatchObject({ key: "prices.undoDone" });
    });

    it("writes into an area's own menu and creates the categories it lacks", async () => {
        const { bundle: file } = await transfer.exportVenueMenu(SUR);
        const renamed = { ...file, categories: file.categories.map((c) => ({ ...c, name: "Hamburguesas" })) };
        const dest = { venueId: SUR, areaId: TERRACE };
        const preview = await transfer.previewMenuImport(renamed, dest);
        // Same ids as this Polaris' rows: each is the very same item.
        expect(preview.plan.items.every((i) => i.status === "same")).toBe(true);
        await expect(transfer.applyMenuImport(renamed, dest, preview.signature, {}, actor)).resolves.toMatchObject({ added: 0, changeId: null });
        await expect(transfer.previewMenuImport(renamed, { venueId: NORTE, areaId: TERRACE })).rejects.toMatchObject({ key: "menuTransfer.areaGone" });
    });

    it("refuses an import when the menu changed since the preview", async () => {
        const { bundle: file } = await transfer.exportVenueMenu(SUR);
        const dest = { venueId: NORTE, areaId: null };
        const preview = await transfer.previewMenuImport(file, dest);
        db.tables.product!.push(product({ id: id(40), categoryId: DRINKS, name: "Burger", price: 1200 }));
        await expect(transfer.applyMenuImport(file, dest, preview.signature, {}, actor)).rejects.toMatchObject({ key: "menuTransfer.moved" });
        expect(db.tables.change).toEqual([]);
    });

    it("keeps an imported item that was sold before Undo", async () => {
        const { bundle: file } = await transfer.exportVenueMenu(SUR);
        const dest = { venueId: NORTE, areaId: null };
        const preview = await transfer.previewMenuImport(file, dest);
        const done = await transfer.applyMenuImport(file, dest, preview.signature, { [COMBO]: "skip" }, actor);
        expect(done).toMatchObject({ added: 1, repriced: 0, skipped: 2 });
        const burger = db.tables.product!.find((p) => p.name === "Burger" && p.id !== BURGER)!;
        db.tables.line!.push({ productId: burger.id });
        await expect(transfer.undoMenuImport(done.changeId!, actor)).resolves.toEqual({ removed: 0, kept: 1 });
        expect(db.tables.product!.some((p) => p.id === burger.id)).toBe(true);
    });
});
