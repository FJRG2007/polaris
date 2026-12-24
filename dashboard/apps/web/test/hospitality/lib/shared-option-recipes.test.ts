/**
 * A recipe for an option of a shared group ("Extra meat" in "Burger extras")
 * is entered per product on the recipe screen, like the product's own
 * options: the screen lists it, and saving it is accepted.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const PRODUCT = "0196f1d2-0000-7000-8000-000000000001";
const SET = "0196f1d2-0000-7000-8000-000000000002";
const BEEF = "0196f1d2-0000-7000-8000-000000000003";

const db = vi.hoisted(() => ({ saved: [] as Array<Record<string, unknown>> }));

vi.mock("@polaris/db", () => {
    const recipe = {
        findMany: vi.fn(async () => []),
        deleteMany: vi.fn(async () => ({ count: 0 })),
        createMany: vi.fn(async ({ data }: { data: Array<Record<string, unknown>> }) => {
            db.saved.push(...data);
            return { count: data.length };
        })
    };
    return {
        Prisma: { DbNull: "DbNull" },
        prisma: {
            hospitalityProduct: {
                findUnique: vi.fn(async () => ({ id: PRODUCT, name: "Burger", price: 900, taxRateBp: 1000, modifiers: [{ id: "cook", name: "Cooking", min: 1, max: 1, options: [{ id: "rare", name: "Rare", price: 0 }] }], modifierSets: [SET] }))
            },
            hospitalityModifierSet: { findMany: vi.fn(async () => [{ id: SET, groups: [{ id: "extras", name: "Extras", min: 0, max: 3, options: [{ id: "meat", name: "Extra meat", price: 150 }, { id: "rare", name: "Rare twin", price: 0 }] }] }]) },
            hospitalityRecipe: recipe,
            hospitalityStockItem: { findMany: vi.fn(async () => [{ id: BEEF, unit: "g", name: "Beef", cost: 1 }]), findFirst: vi.fn(async () => null) },
            hospitalityVenue: { findFirst: vi.fn(async () => null), findMany: vi.fn(async () => []) },
            $transaction: vi.fn(async (run: (tx: unknown) => Promise<unknown>) => run({ hospitalityRecipe: recipe }))
        }
    };
});
vi.mock("@polaris-app/hospitality/src/lib/live", () => ({ publishHospitalityChange: vi.fn() }));
vi.mock("@polaris-app/hospitality/src/lib/manager-alerts", () => ({ tellStockLow: vi.fn() }));
vi.mock("@polaris-app/hospitality/src/lib/events", () => ({}));
vi.mock("@polaris-app/hospitality/src/lib/audit", () => ({ audit: vi.fn() }));

const stock = await import("@polaris-app/hospitality/src/lib/stock");
const ana = { id: "ana", name: "Ana" };

beforeEach(() => {
    db.saved = [];
});

describe("recipes for options of a shared group", () => {
    it("lists the shared group's options after the product's own, each once", async () => {
        const view = await stock.readRecipe(PRODUCT, null);
        expect(view.options).toEqual([{ id: "rare", name: "Rare" }, { id: "meat", name: "Extra meat" }]);
    });

    it("saves a recipe for a shared option, and still refuses an option the product does not have", async () => {
        await stock.saveRecipe({ productId: PRODUCT, optionId: "meat", rows: [{ itemId: BEEF, quantity: 90, unit: "g" }] }, ana);
        expect(db.saved).toEqual([{ productId: PRODUCT, optionId: "meat", itemId: BEEF, quantity: 90, unit: "g" }]);
        await expect(stock.saveRecipe({ productId: PRODUCT, optionId: "forged", rows: [] }, ana)).rejects.toMatchObject({ key: "orders.gone" });
    });
});
