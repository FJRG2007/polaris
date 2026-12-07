/**
 * Merging a duplicate the person picked (item 17) and copying one venue's
 * prices to another (item 16): the merge carries what the duplicate had to the
 * item kept, where that one has none of its own, and then the duplicate goes;
 * the copy is applied as previewed, refused when the target moved, and undone
 * once.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const id = (n: number) => `0196f1d2-0000-7000-8000-${String(n).padStart(12, "0")}`;
const KEEP = id(1);
const DROP = id(2);
const COMBO = id(3);
const SUR = id(10);
const NORTE = id(11);
const TERRACE = id(20);

class Refusal extends Error {
    constructor(readonly key: string) {
        super(key);
    }
}

type Row = Record<string, unknown> & { id?: string };

const db = vi.hoisted(() => ({ tables: {} as Record<string, Row[]>, seq: 0, publish: vi.fn(), offered: false }));

vi.mock("@polaris/db", async () => (await import("../helpers/memory-prisma")).memoryPrisma(db));
vi.mock("@polaris-app/hospitality/src/lib/outcome", () => ({ HospitalityRefusal: Refusal }));
vi.mock("@polaris-app/hospitality/src/lib/live", () => ({ publishHospitalityChange: db.publish }));
vi.mock("@polaris-app/hospitality/src/lib/catalog", () => ({
    refuseOfferedDishes: vi.fn(async () => {
        if (db.offered) throw new Refusal("menu.offeredInSet");
    })
}));

const tools = await import("@polaris-app/hospitality/src/lib/catalog-tools");
const actor = { id: "user-1", name: "Ana", device: false } as never;

beforeEach(() => {
    db.seq = 0;
    db.offered = false;
    db.tables = {
        product: [
            { id: KEEP, name: "Caña", upsellId: null },
            { id: DROP, name: "caña", upsellId: null },
            { id: COMBO, name: "Menú", upsellId: DROP }
        ],
        override: [
            { venueId: SUR, productId: KEEP, price: 260, available: true },
            { venueId: SUR, productId: DROP, price: 999, available: false },
            { venueId: NORTE, productId: DROP, price: 270, available: true }
        ],
        areaOverride: [{ areaId: TERRACE, productId: DROP, price: 300, available: true, listed: true }],
        recipe: [{ productId: DROP, stockItemId: "malt" }],
        stock: [{ id: "keg", productId: DROP }],
        hold: [{ productId: DROP }],
        promotion: [{ id: "promo", productIds: [DROP, KEEP] }],
        change: []
    };
});

describe("mergeProducts", () => {
    it("moves what only the duplicate had, keeps what the kept one has, and removes the duplicate", async () => {
        await tools.mergeProducts(KEEP, DROP, actor);
        expect(db.tables.product!.map((p) => p.id)).toEqual([KEEP, COMBO]);
        // Bar Sur already had its own price for the kept item: it stays.
        expect(db.tables.override).toEqual([
            { venueId: SUR, productId: KEEP, price: 260, available: true },
            { venueId: NORTE, productId: KEEP, price: 270, available: true }
        ]);
        expect(db.tables.areaOverride).toEqual([{ areaId: TERRACE, productId: KEEP, price: 300, available: true, listed: true }]);
        expect(db.tables.recipe).toEqual([{ productId: KEEP, stockItemId: "malt" }]);
        expect(db.tables.stock).toEqual([{ id: "keg", productId: KEEP }]);
        expect(db.tables.hold).toEqual([]);
        expect(db.tables.promotion![0]!.productIds).toEqual([KEEP]);
        expect(db.tables.product!.find((p) => p.id === COMBO)!.upsellId).toBe(KEEP);
        expect(db.tables.change!.map((c) => c.kind)).toEqual(["merge"]);
    });

    it("refuses the same item twice, a gone item, and a dish a set menu still offers", async () => {
        await expect(tools.mergeProducts(KEEP, KEEP, actor)).rejects.toMatchObject({ key: "duplicates.sameProduct" });
        await expect(tools.mergeProducts(KEEP, id(99), actor)).rejects.toMatchObject({ key: "menu.productGone" });
        db.offered = true;
        await expect(tools.mergeProducts(KEEP, DROP, actor)).rejects.toMatchObject({ key: "menu.offeredInSet" });
        expect(db.tables.product).toHaveLength(3);
    });
});

describe("venue price copy", () => {
    it("previews only what changes, applies it, refuses a moved target, and undoes once", async () => {
        const rows = await tools.previewVenueCopy(NORTE, SUR);
        expect(rows.map((r) => [r.name, r.fromPrice, r.toPrice, r.fromAvailable, r.toAvailable])).toEqual([
            ["caña", 999, 270, false, true],
            ["Caña", 260, null, true, true]
        ]);
        const done = await tools.applyVenueCopy(NORTE, SUR, rows, actor);
        expect(done.changed).toBe(2);
        expect(db.tables.override!.filter((o) => o.venueId === SUR)).toEqual([
            { venueId: SUR, productId: KEEP, price: null, available: true },
            { venueId: SUR, productId: DROP, price: 270, available: true }
        ]);
        await expect(tools.undoVenueCopy(done.changeId!, actor)).resolves.toEqual({ reverted: 2 });
        expect(db.tables.override!.find((o) => o.venueId === SUR && o.productId === DROP)).toMatchObject({ price: 999, available: false });
        await expect(tools.undoVenueCopy(done.changeId!, actor)).rejects.toMatchObject({ key: "prices.undoDone" });
    });

    it("refuses a copy when the target changed since the preview, and a venue copied onto itself", async () => {
        const rows = await tools.previewVenueCopy(NORTE, SUR);
        db.tables.override!.find((o) => o.venueId === SUR && o.productId === KEEP)!.price = 275;
        await expect(tools.applyVenueCopy(NORTE, SUR, rows, actor)).rejects.toMatchObject({ key: "venueCopy.moved" });
        await expect(tools.previewVenueCopy(SUR, SUR)).rejects.toMatchObject({ key: "venueCopy.same_venue" });
    });
});
