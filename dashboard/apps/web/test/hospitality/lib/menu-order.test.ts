/**
 * The menu in an order of the manager's own, and a product copied: the
 * positions are written in one parameterized statement scoped to the
 * category, the order screen is told whether to keep that order, and a copy
 * lands right after its original with everything but its scanner code.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const CAT = "0196f1d2-0000-7000-8000-0000000000c1";
const uuid = (n: number) => `0196f1d2-0000-7000-8000-${String(n).padStart(12, "0")}`;

class Refusal extends Error {
    constructor(readonly key: string) {
        super(key);
    }
}

const db = vi.hoisted(() => ({
    raw: [] as Array<{ sql: string; values: unknown[] }>,
    categoryUpdates: [] as unknown[],
    created: [] as Array<Record<string, unknown>>,
    source: null as Record<string, unknown> | null,
    next: null as { position: number } | null,
    publish: vi.fn()
}));

vi.mock("@polaris/db", () => {
    const executeRaw = (strings: TemplateStringsArray, ...values: unknown[]) => {
        db.raw.push({ sql: strings.join("?"), values });
        return Promise.resolve(values.length);
    };
    return {
        Prisma: { DbNull: "DbNull" },
        prisma: {
            $executeRaw: executeRaw,
            $transaction: async (work: unknown[]) => Promise.all(work),
            hospitalityCategory: { updateMany: async (args: unknown) => (db.categoryUpdates.push(args), { count: 1 }) },
            hospitalityProduct: {
                findUnique: async () => db.source,
                findFirst: async () => db.next,
                create: async ({ data }: { data: Record<string, unknown> }) => (db.created.push(data), { id: uuid(99) })
            }
        }
    };
});
vi.mock("@polaris-app/hospitality/src/lib/outcome", () => ({ HospitalityRefusal: Refusal }));
vi.mock("@polaris-app/hospitality/src/lib/live", () => ({ publishHospitalityChange: db.publish }));
vi.mock("@polaris-app/hospitality/src/lib/events", () => ({}));

const catalog = await import("@polaris-app/hospitality/src/lib/catalog");
const schemas = await import("@polaris-app/hospitality/src/model/schemas");

beforeEach(() => {
    db.raw = [];
    db.categoryUpdates = [];
    db.created = [];
    db.next = null;
    db.publish.mockReset();
    db.source = {
        id: uuid(1),
        areaId: null,
        categoryId: CAT,
        name: "Caña",
        description: "Draft beer",
        price: 250,
        taxRateBp: 1000,
        taxClass: "reduced",
        allergens: ["gluten"],
        imageUrl: "/img/cana.webp",
        sku: "8410000",
        station: "bar",
        modifiers: [{ id: "size", name: "Size", min: 1, max: 1, options: [{ id: "s", name: "Small", price: 0 }] }],
        available: true,
        schedule: null,
        translations: { fr: { name: "Demi" } },
        setMenu: null,
        openPrice: false,
        position: 1000,
        createdAt: new Date(),
        updatedAt: new Date()
    };
});

describe("putting the menu in order", () => {
    it("writes a category's products in one statement scoped to it, and keeps that order on the order screen", async () => {
        await catalog.orderProducts(CAT, [uuid(3), uuid(1), uuid(2)], true, "owner");
        expect(db.raw).toHaveLength(1);
        expect(db.raw[0]!.sql).toContain('"HospitalityProduct"');
        expect(db.raw[0]!.sql).toContain('"categoryId"');
        // Parameterized: the ids and the category travel as values, never in the text.
        expect(db.raw[0]!.values).toEqual([[uuid(3), uuid(1), uuid(2)], CAT, null]);
        expect(db.categoryUpdates).toEqual([{ where: { id: CAT, orgId: null }, data: { handOrdered: true } }]);
        expect(db.publish).toHaveBeenCalledWith(expect.objectContaining({ topic: "menu" }));
    });

    it("puts the best sellers first again when asked", async () => {
        await catalog.orderProducts(CAT, [uuid(1)], false, "owner");
        expect(db.categoryUpdates).toEqual([{ where: { id: CAT, orgId: null }, data: { handOrdered: false } }]);
    });

    it("writes the categories' order in one statement", async () => {
        await catalog.orderCategories([uuid(5), uuid(4)], "owner");
        expect(db.raw[0]!.sql).toContain('"HospitalityCategory"');
        expect(db.raw[0]!.values).toEqual([[uuid(5), uuid(4)], null]);
    });

    it("refuses a list with an id twice or none at all", () => {
        expect(schemas.categoryOrderInput.safeParse({ ids: [uuid(1), uuid(1)] }).success).toBe(false);
        expect(schemas.categoryOrderInput.safeParse({ ids: [] }).success).toBe(false);
        expect(schemas.productOrderInput.safeParse({ categoryId: CAT, ids: [uuid(1), uuid(1)], handOrdered: true }).success).toBe(false);
        expect(schemas.productOrderInput.safeParse({ categoryId: CAT, ids: ["nope"], handOrdered: true }).success).toBe(false);
    });
});

describe("duplicating a product", () => {
    it("copies price, category, allergens, options and the rest, under the new name and with no code", async () => {
        db.next = { position: 2000 };
        await expect(catalog.duplicateProduct(uuid(1), "Caña (copy)", "owner")).resolves.toBe(uuid(99));
        const made = db.created[0]!;
        expect(made).toMatchObject({
            name: "Caña (copy)",
            categoryId: CAT,
            price: 250,
            taxClass: "reduced",
            allergens: ["gluten"],
            modifiers: db.source!.modifiers,
            translations: { fr: { name: "Demi" } },
            station: "bar",
            sku: null,
            // Right after the original, before the next one.
            position: 1500
        });
        expect(made).not.toHaveProperty("id");
        expect(made.schedule).toBe("DbNull");
    });

    it("goes last when the original was", async () => {
        await catalog.duplicateProduct(uuid(1), "Caña (copy)", "owner");
        expect(db.created[0]!.position).toBe(1001);
    });

    it("refuses a product that is gone", async () => {
        db.source = null;
        await expect(catalog.duplicateProduct(uuid(1), "X (copy)", "owner")).rejects.toMatchObject({ key: "menu.productGone" });
    });
});
