/**
 * Delivery orders on the server: one opens with its check (the venue's terms
 * copied, no pickup number, never at a table) and a replay writes nothing
 * twice; the board's steps are idempotent, refuse a step on what another
 * screen moved, need a driver to go out and take the payment at the door
 * with the driver on it; another venue's device finds nothing; the fee is a
 * line of its own, free from the threshold on and left off once waived; and
 * the kitchen's send moves a received delivery into the kitchen.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const ORDER = "0196f1d2-0000-7000-8000-0000000000c1";
const VENUE = "0196f1d2-0000-7000-8000-0000000000d1";
const OTHER = "0196f1d2-0000-7000-8000-0000000000d2";
const DRIVER = "0196f1d2-0000-7000-8000-0000000000e1";

type Row = Record<string, unknown>;

const db = vi.hoisted(() => ({
    orders: new Map<string, Row>(),
    deliveries: new Map<string, Row>(),
    lines: [] as Row[],
    staff: [] as Row[],
    venue: { pricesIncludeTax: true, serviceBp: 0, deliveryFee: 250, deliveryFreeOver: 2000, deliveryMinimum: 0, taxRates: { standard: 2100, reduced: 1000 }, country: "ES" } as Row,
    audit: vi.fn(async () => undefined),
    publish: vi.fn()
}));

function where(row: Row, w: Row): boolean {
    return Object.entries(w).every(([k, v]) => {
        if (v && typeof v === "object" && !Array.isArray(v) && !(v instanceof Date)) {
            const cond = v as { in?: unknown[]; not?: unknown };
            if (cond.in) return cond.in.includes(row[k]);
            if ("not" in cond) return row[k] !== cond.not;
            return true;
        }
        return row[k] === v;
    });
}

// "Works at the venue" (model/staff-venues) read as the venue it names: these people have no other venues.
const atVenue = <W extends Record<string, unknown>>(w: W): W => {
    const or = w.OR as Array<{ venueId?: string; alsoVenueIds?: unknown }> | undefined;
    if (or?.[0]?.venueId !== undefined && or[1]?.alsoVenueIds) {
        const { OR: _or, ...rest } = w;
        return { ...rest, venueId: or[0].venueId } as unknown as W;
    }
    const and = w.AND as Array<Record<string, unknown>> | undefined;
    return and ? (Object.assign({}, ...and.map(atVenue)) as W) : w;
};

vi.mock("@polaris/db", () => {
    const client = {
        hospitalityVenue: { findUnique: vi.fn(async () => db.venue) },
        hospitalityCounter: { upsert: vi.fn(async () => ({ value: 1 })) },
        hospitalityTable: { updateMany: vi.fn(async () => ({ count: 0 })), findFirst: vi.fn(async () => ({ id: "t" })) },
        hospitalityStaff: { findFirst: vi.fn(async ({ where: w }: { where: Row }) => db.staff.find((s) => where(s, atVenue(w))) ?? null) },
        hospitalityOrder: {
            findUnique: vi.fn(async ({ where: w }: { where: { id: string } }) => db.orders.get(w.id) ?? null),
            findFirst: vi.fn(async () => null),
            createMany: vi.fn(async ({ data }: { data: Row[] }) => {
                const fresh = data.filter((r) => !db.orders.has(r.id as string));
                for (const r of fresh) db.orders.set(r.id as string, { status: "open", ...r, lines: [], payments: [] });
                return { count: fresh.length };
            }),
            updateMany: vi.fn(async () => ({ count: 1 }))
        },
        hospitalityDelivery: {
            findUnique: vi.fn(async ({ where: w }: { where: { orderId: string } }) => db.deliveries.get(w.orderId) ?? null),
            findMany: vi.fn(async ({ where: w }: { where: Row }) => [...db.deliveries.values()].filter((d) => where(d, w))),
            createMany: vi.fn(async ({ data }: { data: Row[] }) => {
                const fresh = data.filter((r) => !db.deliveries.has(r.orderId as string));
                for (const r of fresh) db.deliveries.set(r.orderId as string, { status: "received", feeLineId: null, driverId: null, driverName: "", ...r });
                return { count: fresh.length };
            }),
            updateMany: vi.fn(async ({ where: w, data }: { where: Row; data: Row }) => {
                const row = db.deliveries.get(w.orderId as string);
                if (!row || !where(row, w)) return { count: 0 };
                Object.assign(row, data);
                return { count: 1 };
            }),
            update: vi.fn(async ({ where: w, data }: { where: { orderId: string }; data: Row }) => Object.assign(db.deliveries.get(w.orderId)!, data))
        },
        hospitalityOrderLine: {
            findMany: vi.fn(async ({ where: w }: { where: { orderId: string } }) => db.lines.filter((l) => l.orderId === w.orderId)),
            create: vi.fn(async ({ data }: { data: Row }) => (db.lines.push({ promoOff: 0, surcharge: 0, modifiers: [], discount: null, ...data }), data)),
            update: vi.fn(async ({ where: w, data }: { where: { id: string }; data: Row }) => Object.assign(db.lines.find((l) => l.id === w.id)!, data))
        },
        hospitalityAuditEvent: { create: vi.fn(async () => ({})) }
    };
    return {
        Prisma: { DbNull: "DbNull", PrismaClientKnownRequestError: class extends Error {} },
        prisma: { ...client, $transaction: vi.fn(async (run: (t: unknown) => Promise<unknown>) => run(client)) }
    };
});
vi.mock("@polaris-app/hospitality/src/lib/live", () => ({ publishHospitalityChange: db.publish }));
vi.mock("@polaris-app/hospitality/src/lib/i18n", () => ({ hospitalityT: async () => (key: string) => key }));
vi.mock("@polaris-app/hospitality/src/lib/audit", async (load) => ({ ...(await load<object>()), audit: db.audit }));

const orders = await import("@polaris-app/hospitality/src/lib/orders");
const delivery = await import("@polaris-app/hospitality/src/lib/delivery");
const { openOrderInput } = await import("@polaris-app/hospitality/src/model/order-schemas");
const { prisma } = (await import("@polaris/db")) as unknown as { prisma: Parameters<typeof delivery.keepDeliveryFee>[0] };

const waiter = { id: "u", name: "Ana" };
const details = { name: "Lucía", phone: "600 11 22 33", street: "Calle Feria", number: "12", payment: "cash", changeFor: 5000 };
const line = (id: string, unitPrice: number, status = "sent") => ({ id, orderId: ORDER, unitPrice, quantity: 1, taxRateBp: 1000, modifiers: [], discount: null, status, promoOff: 0, surcharge: 0 });

async function taken() {
    await orders.openOrder(openOrderInput.parse({ id: ORDER, venueId: VENUE, tableId: null, takeaway: true, delivery: details }), waiter);
    return db.deliveries.get(ORDER)!;
}

beforeEach(() => {
    db.orders.clear();
    db.deliveries.clear();
    db.lines = [];
    db.staff = [{ id: DRIVER, venueId: VENUE, active: true, name: "Luis" }];
    db.venue = { pricesIncludeTax: true, serviceBp: 0, deliveryFee: 250, deliveryFreeOver: 2000, deliveryMinimum: 0, taxRates: { standard: 2100, reduced: 1000 }, country: "ES" };
    db.audit.mockClear();
    db.publish.mockClear();
});

describe("taking a delivery", () => {
    it("opens the check as a delivery named for the customer, with no pickup number, and the venue's terms copied", async () => {
        const row = await taken();
        expect(db.orders.get(ORDER)).toMatchObject({ channel: "delivery", label: "Lucía", pickupNo: null, tableId: null, serviceBp: 0 });
        expect(row).toMatchObject({ venueId: VENUE, name: "Lucía", phoneKey: "600112233", fee: 250, freeOver: 2000, minimum: 0, feeTaxBp: 2100, changeFor: 5000, status: "received" });
    });

    it("writes nothing twice on a replay of the open", async () => {
        await taken();
        await taken();
        expect(db.deliveries.size).toBe(1);
        expect(db.audit).toHaveBeenCalledTimes(1);
    });

    it("is never at a table", async () => {
        await expect(orders.openOrder(openOrderInput.parse({ id: ORDER, venueId: VENUE, tableId: "0196f1d2-0000-7000-8000-0000000000f1", delivery: details }), waiter)).rejects.toMatchObject({ key: "delivery.atTable" });
    });

    it("keeps a venue that never set terms free of any fee", async () => {
        db.venue = { ...db.venue, deliveryFee: 0, deliveryFreeOver: 0 };
        await taken();
        db.lines = [line("a", 1500)];
        await delivery.keepDeliveryFee(prisma as never, ORDER);
        expect(db.lines).toHaveLength(1);
    });
});

describe("the fee line", () => {
    it("is added once there is something on the check, at the standard rate and never sent", async () => {
        await taken();
        await delivery.keepDeliveryFee(prisma as never, ORDER);
        expect(db.lines).toHaveLength(0);
        db.lines = [line("a", 1500)];
        await delivery.keepDeliveryFee(prisma as never, ORDER);
        const fee = db.lines.find((l) => l.id === db.deliveries.get(ORDER)!.feeLineId)!;
        expect(fee).toMatchObject({ name: "delivery.feeLine", unitPrice: 250, taxRateBp: 2100, status: "served", productId: null });
        await delivery.keepDeliveryFee(prisma as never, ORDER);
        expect(db.lines).toHaveLength(2);
    });

    it("goes to nothing from the free threshold on, and stays off once staff waived it", async () => {
        await taken();
        db.lines = [line("a", 1500)];
        await delivery.keepDeliveryFee(prisma as never, ORDER);
        const feeId = db.deliveries.get(ORDER)!.feeLineId as string;
        db.lines.push(line("b", 600));
        await delivery.keepDeliveryFee(prisma as never, ORDER);
        expect(db.lines.find((l) => l.id === feeId)!.unitPrice).toBe(0);
        db.lines = db.lines.filter((l) => l.id !== "b");
        db.lines.find((l) => l.id === feeId)!.status = "void";
        await delivery.keepDeliveryFee(prisma as never, ORDER);
        expect(db.lines.find((l) => l.id === feeId)).toMatchObject({ status: "void", unitPrice: 0 });
    });

    it("keeps a check below the minimum out of the kitchen", async () => {
        db.venue = { ...db.venue, deliveryMinimum: 2000 };
        await taken();
        db.lines = [line("a", 1500, "pending")];
        await expect(delivery.checkMinimum(prisma as never, ORDER)).rejects.toMatchObject({ key: "delivery.belowMinimum" });
        db.lines.push(line("b", 500, "pending"));
        await expect(delivery.checkMinimum(prisma as never, ORDER)).resolves.toBeUndefined();
    });
});

describe("the kitchen's moves", () => {
    it("puts a received delivery in the kitchen when it is sent, and ready when the fee is all that is left", async () => {
        await taken();
        db.lines = [line("a", 1500, "sent")];
        expect(await delivery.kitchenMoves(prisma as never, [ORDER], waiter, VENUE)).toBe(true);
        expect(db.deliveries.get(ORDER)).toMatchObject({ status: "kitchen" });
        db.deliveries.get(ORDER)!.feeLineId = "fee";
        db.lines = [line("a", 1500, "ready"), { ...line("fee", 250, "served") }];
        await delivery.kitchenMoves(prisma as never, [ORDER], waiter, VENUE);
        expect(db.deliveries.get(ORDER)!.status).toBe("ready");
        expect(db.deliveries.get(ORDER)!.readyAt).toBeInstanceOf(Date);
    });
});

describe("the board's steps", () => {
    const collect = vi.fn(async () => undefined);
    beforeEach(() => collect.mockClear());

    it("changes nothing on a step already taken, and refuses one on what another screen moved", async () => {
        await taken();
        db.deliveries.get(ORDER)!.status = "kitchen";
        await delivery.moveDelivery({ orderId: ORDER, from: "received", to: "kitchen" }, waiter, collect);
        expect(db.audit).toHaveBeenCalledTimes(1);
        await expect(delivery.moveDelivery({ orderId: ORDER, from: "received", to: "ready" }, waiter, collect)).rejects.toMatchObject({ key: "delivery.changed" });
    });

    it("sends nobody out without a driver, and a driver of another venue is refused", async () => {
        await taken();
        db.deliveries.get(ORDER)!.status = "ready";
        await expect(delivery.moveDelivery({ orderId: ORDER, from: "ready", to: "out" }, waiter, collect)).rejects.toMatchObject({ key: "delivery.noDriver" });
        db.staff = [{ id: DRIVER, venueId: OTHER, active: true, name: "Luis" }];
        await expect(delivery.assignDriver(ORDER, DRIVER, waiter)).rejects.toMatchObject({ key: "delivery.noSuchDriver" });
        db.staff = [{ id: DRIVER, venueId: VENUE, active: true, name: "Luis" }];
        await delivery.assignDriver(ORDER, DRIVER, waiter);
        await delivery.moveDelivery({ orderId: ORDER, from: "ready", to: "out" }, waiter, collect);
        expect(db.deliveries.get(ORDER)).toMatchObject({ status: "out", driverName: "Luis" });
        expect(db.deliveries.get(ORDER)!.outAt).toBeInstanceOf(Date);
    });

    it("takes the payment at the door with the driver on it when it is delivered", async () => {
        await taken();
        Object.assign(db.deliveries.get(ORDER)!, { status: "out", driverId: DRIVER, driverName: "Luis" });
        Object.assign(db.orders.get(ORDER)!, { discount: null, taxIncluded: true, serviceBp: 0, lines: [line("a", 1500), line("fee", 250, "served")], payments: [] });
        await delivery.moveDelivery({ orderId: ORDER, from: "out", to: "delivered", paymentId: "0196f1d2-0000-7000-8000-0000000000p1" }, waiter, collect);
        expect(collect).toHaveBeenCalledWith({ orderId: ORDER, paymentId: "0196f1d2-0000-7000-8000-0000000000p1", method: "cash", due: 1750, changeFor: 5000, driverId: DRIVER });
        expect(db.deliveries.get(ORDER)!.status).toBe("delivered");
    });

    it("refuses to mark delivered one that was to be paid before it left and was not", async () => {
        await taken();
        Object.assign(db.deliveries.get(ORDER)!, { status: "out", driverId: DRIVER, payment: "paid" });
        Object.assign(db.orders.get(ORDER)!, { discount: null, taxIncluded: true, serviceBp: 0, lines: [line("a", 1500)], payments: [] });
        await expect(delivery.moveDelivery({ orderId: ORDER, from: "out", to: "delivered", paymentId: "0196f1d2-0000-7000-8000-0000000000p1" }, waiter, collect)).rejects.toMatchObject({ key: "delivery.unpaid" });
        expect(collect).not.toHaveBeenCalled();
    });

    it("answers another venue's device as if the delivery did not exist", async () => {
        await taken();
        const device = { id: "d", name: "Tablet", device: true, venueId: OTHER };
        await expect(delivery.moveDelivery({ orderId: ORDER, from: "received", to: "kitchen" }, device, collect)).rejects.toMatchObject({ key: "orders.gone" });
        await expect(delivery.assignDriver(ORDER, DRIVER, device)).rejects.toMatchObject({ key: "orders.gone" });
        await expect(delivery.editDelivery(ORDER, { ...details, floor: "", postcode: "", city: "", notes: "", wantedAt: null, payment: "cash" }, device)).rejects.toMatchObject({ key: "orders.gone" });
    });

    it("refuses to cancel a paid delivery: its money goes back from the paid checks", async () => {
        await taken();
        Object.assign(db.orders.get(ORDER)!, { status: "paid", _count: { payments: 1 } });
        await expect(delivery.cancellable(ORDER, waiter)).rejects.toMatchObject({ key: "delivery.paidCancel" });
    });
});
