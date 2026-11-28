/**
 * Takeaway numbers: a takeaway open takes the next number once (a replay takes
 * none), calling and collecting are idempotent (a second tap writes no audit
 * row), an order without a number is refused, and the kitchen's last bump
 * calls the order in the same transaction.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const ORDER = "0196f1d2-0000-7000-8000-0000000000c1";
const VENUE = "0196f1d2-0000-7000-8000-0000000000d1";

const db = vi.hoisted(() => ({
    order: null as null | Record<string, unknown>,
    stored: new Set<string>(),
    counter: 0,
    created: [] as Record<string, unknown>[],
    matches: 1,
    pickupOrders: [] as Record<string, unknown>[],
    updates: [] as unknown[],
    audit: vi.fn(async () => undefined),
    publish: vi.fn()
}));

vi.mock("@polaris/db", () => {
    const tx = {
        hospitalityVenue: { findUnique: vi.fn(async () => ({ pricesIncludeTax: true })) },
        hospitalityCounter: { upsert: vi.fn(async () => ({ value: ++db.counter })) },
        hospitalityTable: { updateMany: vi.fn(async () => ({ count: 0 })) },
        hospitalityOrder: {
            findUnique: vi.fn(async ({ where }: { where: { id: string } }) => (db.stored.has(where.id) ? { id: where.id } : null)),
            findMany: vi.fn(async () => db.pickupOrders),
            createMany: vi.fn(async ({ data }: { data: Record<string, unknown>[] }) => {
                const fresh = data.filter((r) => !db.stored.has(r.id as string));
                for (const r of fresh) {
                    db.stored.add(r.id as string);
                    db.created.push(r);
                }
                return { count: fresh.length };
            }),
            updateMany: vi.fn(async (args: unknown) => {
                db.updates.push(args);
                return { count: db.matches };
            })
        }
    };
    return {
        Prisma: { DbNull: "DbNull", PrismaClientKnownRequestError: class extends Error {} },
        prisma: {
            hospitalityOrder: {
                findUnique: vi.fn(async ({ where }: { where: { id: string } }) => (db.order ?? (db.stored.has(where.id) ? { id: where.id, venueId: VENUE } : null)))
            },
            $transaction: vi.fn(async (run: (t: unknown) => Promise<unknown>) => run(tx))
        },
        tx
    };
});
vi.mock("@polaris-app/hospitality/src/lib/live", () => ({ publishHospitalityChange: db.publish }));
vi.mock("@polaris-app/hospitality/src/lib/audit", async (load) => ({ ...(await load<object>()), audit: db.audit }));

const orders = await import("@polaris-app/hospitality/src/lib/orders");
const pickup = await import("@polaris-app/hospitality/src/lib/pickup");
const { openOrderInput } = await import("@polaris-app/hospitality/src/model/order-schemas");
const { tx } = (await import("@polaris/db")) as unknown as { tx: unknown };

const waiter = { id: "u", name: "Ana" };

beforeEach(() => {
    db.order = null;
    db.stored.clear();
    db.counter = 0;
    db.created = [];
    db.matches = 1;
    db.pickupOrders = [];
    db.updates = [];
    db.audit.mockClear();
    db.publish.mockClear();
});

describe("opening a takeaway", () => {
    it("takes the next number of the day and labels the order with it", async () => {
        await orders.openOrder(openOrderInput.parse({ id: ORDER, venueId: VENUE, tableId: null, takeaway: true }), waiter);
        expect(db.created[0]).toMatchObject({ pickupNo: 1, label: "#1", tableId: null });
    });

    it("takes no number on a replay and none for a table's check", async () => {
        const input = openOrderInput.parse({ id: ORDER, venueId: VENUE, tableId: null, takeaway: true });
        await orders.openOrder(input, waiter);
        await orders.openOrder(input, waiter);
        expect(db.counter).toBe(1);
        await orders.openOrder(openOrderInput.parse({ id: "0196f1d2-0000-7000-8000-0000000000c2", venueId: VENUE, tableId: null }), waiter);
        expect(db.created[1]).toMatchObject({ pickupNo: null, label: "" });
        expect(db.counter).toBe(1);
    });
});

describe("calling and collecting", () => {
    it("audits a call once: a second tap that changes nothing writes nothing", async () => {
        db.order = { venueId: VENUE, pickupNo: 4, status: "paid" };
        await pickup.callOrder(ORDER, true, waiter);
        expect(db.audit).toHaveBeenCalledTimes(1);
        db.matches = 0;
        await pickup.callOrder(ORDER, true, waiter);
        await pickup.collectOrder(ORDER, true, waiter);
        expect(db.audit).toHaveBeenCalledTimes(1);
        expect(db.publish).toHaveBeenCalledTimes(1);
    });

    it("refuses an order with no number and a voided one", async () => {
        db.order = { venueId: VENUE, pickupNo: null, status: "open" };
        await expect(pickup.callOrder(ORDER, true, waiter)).rejects.toMatchObject({ key: "pickup.notTakeaway" });
        db.order = { venueId: VENUE, pickupNo: 2, status: "void" };
        await expect(pickup.collectOrder(ORDER, true, waiter)).rejects.toMatchObject({ key: "orders.closed" });
    });
});

describe("callWhenReady", () => {
    it("calls an order once its every live line is ready and takes the call back on a recall", async () => {
        db.pickupOrders = [
            { id: "a", pickupNo: 1, readyAt: null, lines: [{ status: "ready" }, { status: "void" }] },
            { id: "b", pickupNo: 2, readyAt: null, lines: [{ status: "ready" }, { status: "sent" }] },
            { id: "c", pickupNo: 3, readyAt: new Date(), lines: [{ status: "sent" }] }
        ];
        const changed = await pickup.callWhenReady(tx as never, ["a", "b", "c"], waiter, VENUE);
        expect(changed).toBe(true);
        const ids = (db.updates as { where: { id: string } }[]).map((u) => u.where.id);
        expect(ids).toEqual(["a", "c"]);
        expect((db.updates[0] as { data: { readyAt: unknown } }).data.readyAt).toBeInstanceOf(Date);
        expect((db.updates[1] as { data: { readyAt: unknown } }).data.readyAt).toBeNull();
    });
});
