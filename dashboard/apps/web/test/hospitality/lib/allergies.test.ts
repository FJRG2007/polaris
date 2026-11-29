/**
 * Setting a check's allergies writes the whole list once: the same list again
 * changes nothing (no version bump, no audit), a closed check refuses, and a
 * change tells the floor and the kitchen.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const ORDER = "0196f1d2-0000-7000-8000-0000000000c1";

const db = vi.hoisted(() => ({
    order: { id: "", venueId: "v", status: "open", taxIncluded: true, allergies: [] as string[] },
    update: vi.fn(async () => ({})),
    touch: vi.fn(async () => undefined),
    audit: vi.fn(async () => undefined),
    publish: vi.fn()
}));

vi.mock("@polaris/db", () => {
    const tx = { hospitalityOrder: { update: db.update } };
    return {
        Prisma: { DbNull: "DbNull", PrismaClientKnownRequestError: class extends Error {} },
        prisma: {
            hospitalityOrder: { findUnique: vi.fn(async () => db.order), findUniqueOrThrow: vi.fn(async () => db.order) },
            $transaction: vi.fn(async (run: (t: unknown) => Promise<unknown>) => run(tx))
        }
    };
});
vi.mock("@polaris-app/hospitality/src/lib/live", () => ({ publishHospitalityChange: db.publish }));
vi.mock("@polaris-app/hospitality/src/lib/audit", async (load) => ({ ...(await load<object>()), audit: db.audit, touchOrder: db.touch }));

const orders = await import("@polaris-app/hospitality/src/lib/orders");
const { allergiesInput } = await import("@polaris-app/hospitality/src/model/order-schemas");

const waiter = { id: "u", name: "Ana" };

beforeEach(() => {
    db.order = { id: ORDER, venueId: "v", status: "open", taxIncluded: true, allergies: [] };
    for (const fn of [db.update, db.touch, db.audit, db.publish]) fn.mockClear();
});

describe("setAllergies", () => {
    it("writes the list, audits from and to, and tells the floor and the kitchen", async () => {
        await orders.setAllergies(allergiesInput.parse({ orderId: ORDER, allergies: ["milk", "gluten"] }), waiter);
        expect(db.update).toHaveBeenCalledWith({ where: { id: ORDER }, data: { allergies: ["gluten", "milk"] } });
        expect(db.touch).toHaveBeenCalledOnce();
        expect(db.audit).toHaveBeenCalledWith(expect.anything(), waiter, expect.objectContaining({ kind: "order.allergies", payload: { from: [], to: ["gluten", "milk"] } }));
        expect(db.publish.mock.calls.map(([c]) => c.topic)).toEqual(["orders", "kitchen"]);
    });

    it("changes nothing when the list is the one stored", async () => {
        db.order.allergies = ["gluten", "milk"];
        await orders.setAllergies(allergiesInput.parse({ orderId: ORDER, allergies: ["milk", "gluten"] }), waiter);
        expect(db.update).not.toHaveBeenCalled();
        expect(db.audit).not.toHaveBeenCalled();
        expect(db.publish).not.toHaveBeenCalled();
    });

    it("refuses a closed check", async () => {
        db.order.status = "paid";
        await expect(orders.setAllergies(allergiesInput.parse({ orderId: ORDER, allergies: ["nuts"] }), waiter)).rejects.toThrow("orders.closed");
        expect(db.update).not.toHaveBeenCalled();
    });
});
