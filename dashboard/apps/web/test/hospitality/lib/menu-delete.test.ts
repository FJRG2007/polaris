/**
 * BUG-0199: a product and a category deleted from the menu. A product goes at
 * once (an open check keeps the line it rang up), unless a set menu still
 * offers it as a dish; a category with products is refused unless the person
 * chose to delete them with it, and then both go in one transaction.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const uuid = (n: number) => `0196f1d2-0000-7000-8000-${String(n).padStart(12, "0")}`;
const TAPAS = uuid(1);
const DRINKS = uuid(2);
const CROQUETAS = uuid(11);
const BRAVAS = uuid(12);
const CANA = uuid(13);
const MENU_DIA = uuid(14);

class Refusal extends Error {
    constructor(readonly key: string, readonly values?: Record<string, unknown>) {
        super(key);
    }
}

type Product = { id: string; name: string; categoryId: string; setMenu: unknown };

const db = vi.hoisted(() => ({
    products: [] as Product[],
    categories: [] as string[],
    transactions: 0,
    publish: vi.fn()
}));

vi.mock("@polaris/db", () => {
    const DbNull = Symbol("DbNull");
    const pick = (where: { categoryId?: string; setMenu?: { not: unknown } }) =>
        db.products.filter((p) => (where.categoryId ? p.categoryId === where.categoryId : true) && (where.setMenu ? p.setMenu !== null : true));
    const products = {
        findMany: vi.fn(async ({ where }: { where: { categoryId?: string; setMenu?: { not: unknown } } }) => pick(where)),
        deleteMany: vi.fn(async ({ where }: { where: { id?: string; categoryId?: string } }) => {
            const before = db.products.length;
            db.products = db.products.filter((p) => (where.id ? p.id !== where.id : p.categoryId !== where.categoryId));
            return { count: before - db.products.length };
        })
    };
    const categories = {
        deleteMany: vi.fn(async ({ where }: { where: { id: string } }) => {
            db.categories = db.categories.filter((c) => c !== where.id);
            return { count: 1 };
        })
    };
    return {
        Prisma: { DbNull },
        prisma: {
            hospitalityProduct: products,
            hospitalityCategory: categories,
            $transaction: vi.fn(async (work: Array<Promise<unknown>>) => {
                db.transactions += 1;
                return Promise.all(work);
            })
        }
    };
});
vi.mock("@polaris-app/hospitality/src/lib/outcome", () => ({ HospitalityRefusal: Refusal }));
vi.mock("@polaris-app/hospitality/src/lib/live", () => ({ publishHospitalityChange: db.publish }));
vi.mock("@polaris-app/hospitality/src/lib/events", () => ({}));

const { deleteCategory, deleteProduct } = await import("@polaris-app/hospitality/src/lib/catalog");
const { categoryDeleteInput } = await import("@polaris-app/hospitality/src/model/schemas");
const { setMenusOffering } = await import("@polaris-app/hospitality/src/model/set-menus");

const setMenuOf = (...dishes: string[]) => ({
    courses: [{ id: "first", name: "Primero", course: 1, picks: 1, required: true, options: dishes.map((productId) => ({ productId, supplement: 0 })) }]
});

beforeEach(() => {
    db.products = [
        { id: CROQUETAS, name: "Croquetas", categoryId: TAPAS, setMenu: null },
        { id: BRAVAS, name: "Bravas", categoryId: TAPAS, setMenu: null },
        { id: CANA, name: "Caña", categoryId: DRINKS, setMenu: null }
    ];
    db.categories = [TAPAS, DRINKS];
    db.transactions = 0;
    db.publish.mockClear();
});

describe("deleting a product (BUG-0199)", () => {
    it("removes it and tells the screens", async () => {
        await deleteProduct(BRAVAS, "owner");
        expect(db.products.map((p) => p.id)).toEqual([CROQUETAS, CANA]);
        expect(db.publish).toHaveBeenCalledWith({ venueId: null, actorId: "owner", topic: "menu" });
    });

    it("refuses a dish a set menu still offers, naming the set menu", async () => {
        db.products.push({ id: MENU_DIA, name: "Menú del día", categoryId: TAPAS, setMenu: setMenuOf(CROQUETAS) });
        await expect(deleteProduct(CROQUETAS, "owner")).rejects.toMatchObject({ key: "menu.inSetMenu", values: { name: "Menú del día" } });
        expect(db.products).toHaveLength(4);
        expect(db.publish).not.toHaveBeenCalled();
        // The set menu itself can go.
        await deleteProduct(MENU_DIA, "owner");
        expect(db.products.map((p) => p.id)).not.toContain(MENU_DIA);
    });
});

describe("deleting a category (BUG-0199)", () => {
    it("deletes an empty one", async () => {
        db.products = db.products.filter((p) => p.categoryId !== DRINKS);
        await deleteCategory(DRINKS, "owner");
        expect(db.categories).toEqual([TAPAS]);
    });

    it("refuses one with products unless asked to delete them with it", async () => {
        await expect(deleteCategory(TAPAS, "owner")).rejects.toMatchObject({ key: "menu.categoryNotEmpty" });
        expect(db.categories).toEqual([TAPAS, DRINKS]);
        await deleteCategory(TAPAS, "owner", true);
        expect(db.categories).toEqual([DRINKS]);
        expect(db.products.map((p) => p.id)).toEqual([CANA]);
        expect(db.transactions).toBe(1);
    });

    it("refuses when a set menu elsewhere offers one of its products", async () => {
        db.products.push({ id: MENU_DIA, name: "Menú del día", categoryId: DRINKS, setMenu: setMenuOf(BRAVAS) });
        await expect(deleteCategory(TAPAS, "owner", true)).rejects.toMatchObject({ key: "menu.inSetMenu", values: { name: "Menú del día" } });
        expect(db.categories).toEqual([TAPAS, DRINKS]);
        expect(db.products).toHaveLength(4);
    });

    it("keeps refusing by default: an older screen never deletes products it did not name", () => {
        expect(categoryDeleteInput.parse({ id: TAPAS })).toEqual({ id: TAPAS, withProducts: false });
        expect(categoryDeleteInput.safeParse({ id: "nope" }).success).toBe(false);
    });
});

describe("setMenusOffering", () => {
    it("names the set menus offering a dish that goes, leaving out set menus that go too", () => {
        const products = [
            { id: CROQUETAS, name: "Croquetas", setMenu: null },
            { id: MENU_DIA, name: "Menú del día", setMenu: setMenuOf(CROQUETAS) },
            { id: CANA, name: "Caña" }
        ];
        expect(setMenusOffering(new Set([CROQUETAS]), products)).toEqual(["Menú del día"]);
        expect(setMenusOffering(new Set([CROQUETAS, MENU_DIA]), products)).toEqual([]);
        expect(setMenusOffering(new Set([CANA]), products)).toEqual([]);
    });
});
