/**
 * One product's menu price set from the API: written as a bulk change of one
 * product, so it moves only from the price the caller saw, lands on the
 * menu's trail with the old and new price (what Undo reads), and the screens
 * hear of it; the same price again writes nothing.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const PRODUCT = "0196f1d2-0000-7000-8000-0000000000c1";

class Refusal extends Error {
    constructor(readonly key: string) {
        super(key);
    }
}

const db = vi.hoisted(() => ({
    price: 450,
    trail: [] as Array<Record<string, unknown>>,
    publish: vi.fn()
}));

vi.mock("@polaris/db", () => {
    const client = {
        hospitalityProduct: {
            updateMany: vi.fn(async ({ where, data }: { where: { id: string; price: number }; data: { price: number } }) => {
                if (where.price !== db.price) return { count: 0 };
                db.price = data.price;
                return { count: 1 };
            })
        },
        hospitalityCatalogChange: {
            create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => {
                db.trail.push(data);
                return { id: "change-1" };
            })
        }
    };
    return { Prisma: {}, prisma: { ...client, $transaction: vi.fn(async (run: (tx: unknown) => Promise<unknown>) => run(client)) } };
});
vi.mock("@polaris-app/hospitality/src/lib/outcome", () => ({ HospitalityRefusal: Refusal }));
vi.mock("@polaris-app/hospitality/src/lib/live", () => ({ publishHospitalityChange: db.publish }));
vi.mock("@polaris-app/hospitality/src/lib/events", () => ({}));

const { setMenuPrice } = await import("@polaris-app/hospitality/src/lib/catalog");

const actor = { id: "user-1", name: "Owner" };

beforeEach(() => {
    db.price = 450;
    db.trail = [];
    db.publish.mockReset();
});

describe("a product's menu price from the API", () => {
    it("moves it from the price seen, on the menu's trail, and tells the screens", async () => {
        await expect(setMenuPrice(PRODUCT, 450, 520, actor)).resolves.toEqual({ changed: 1, changeId: "change-1" });
        expect(db.price).toBe(520);
        expect(db.trail[0]).toMatchObject({ kind: "prices", actorId: "user-1", actorName: "Owner", payload: { change: { kind: "amount", value: 70, rule: "none" }, steps: [{ id: PRODUCT, from: 450, to: 520 }] } });
        expect(db.publish).toHaveBeenCalledWith(expect.objectContaining({ topic: "menu" }));
    });

    it("lowers a price too, and writes nothing for the same price", async () => {
        await setMenuPrice(PRODUCT, 450, 100, actor);
        expect(db.price).toBe(100);
        await expect(setMenuPrice(PRODUCT, 100, 100, actor)).resolves.toEqual({ changed: 0, changeId: null });
        expect(db.trail).toHaveLength(1);
    });

    it("refuses when the price moved since it was seen", async () => {
        await expect(setMenuPrice(PRODUCT, 400, 500, actor)).rejects.toMatchObject({ key: "prices.moved" });
        expect(db.price).toBe(450);
        expect(db.trail).toHaveLength(0);
    });
});
