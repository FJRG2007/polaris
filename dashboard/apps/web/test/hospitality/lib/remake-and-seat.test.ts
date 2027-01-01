/**
 * A remake is a new zero-priced line sent at once to the same station, course
 * and seat; a retry with the same id makes one; a line not sent yet (or
 * voided) cannot be remade. Moving a line's seat works after it was sent and
 * leaves prices and the kitchen alone.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const ORDER = "0196f1d2-0000-7000-8000-0000000000c1";
const LINE = "0196f1d2-0000-7000-8000-0000000000a1";
const REMAKE = "0196f1d2-0000-7000-8000-0000000000b1";

const db = vi.hoisted(() => ({
    line: null as null | Record<string, unknown>,
    order: { id: "", venueId: "v", status: "open", taxIncluded: true },
    created: [] as unknown[],
    stored: new Set<string>(),
    updated: vi.fn(async () => ({})),
    audit: vi.fn(async () => undefined),
    publish: vi.fn()
}));

vi.mock("@polaris/db", () => {
    const tx = {
        hospitalityPrintJob: { create: vi.fn(async () => ({})), findMany: vi.fn(async () => []) },
        hospitalityOrderLine: {
            createMany: vi.fn(async ({ data }: { data: { id: string }[] }) => {
                const fresh = data.filter((r) => !db.stored.has(r.id));
                for (const r of fresh) {
                    db.stored.add(r.id);
                    db.created.push(r);
                }
                return { count: fresh.length };
            }),
            update: db.updated
        }
    };
    return {
        Prisma: { DbNull: "DbNull", PrismaClientKnownRequestError: class extends Error {} },
        prisma: {
            hospitalityPrintJob: { create: vi.fn(async () => ({})), findMany: vi.fn(async () => []) },
            hospitalityOrderLine: { findUnique: vi.fn(async () => db.line) },
            hospitalityOrder: { findUnique: vi.fn(async () => db.order) },
            // The venue's preparation mode: the kitchen screen, as every venue had before modes.
            hospitalityVenue: { findUnique: vi.fn(async () => ({ prepStep: true, prepMode: "screen" })) },
            hospitalityStation: { findMany: vi.fn(async () => []) },
            $transaction: vi.fn(async (run: (t: unknown) => Promise<unknown>) => run(tx))
        }
    };
});
vi.mock("@polaris-app/hospitality/src/lib/live", () => ({ publishHospitalityChange: db.publish }));
vi.mock("@polaris-app/hospitality/src/lib/audit", async (load) => ({ ...(await load<object>()), audit: db.audit, touchOrder: vi.fn(async () => undefined) }));

const orders = await import("@polaris-app/hospitality/src/lib/orders");
const { lineSeatInput, remakeInput } = await import("@polaris-app/hospitality/src/model/order-schemas");

const waiter = { id: "u", name: "Ana" };
const sentLine = (patch: object = {}) => ({
    id: LINE,
    orderId: ORDER,
    productId: "p",
    name: "Burger",
    unitPrice: 1250,
    taxRateBp: 1000,
    quantity: 2,
    modifiers: [{ name: "Cheese", price: 150 }],
    note: "no onion",
    course: 2,
    seat: 3,
    station: "grill",
    status: "sent",
    ...patch
});
const remake = () => remakeInput.parse({ id: REMAKE, lineId: LINE, reason: " Sent back " });
const reset = () => {
    db.order = { id: ORDER, venueId: "v", status: "open", taxIncluded: true };
    db.line = sentLine();
    db.created = [];
    db.stored = new Set();
    for (const f of [db.audit, db.publish, db.updated]) f.mockClear();
};

describe("hospitality remake a line", () => {
    beforeEach(reset);

    it("makes a zero-priced copy sent at once to the same station, course and seat", async () => {
        const answer = await orders.remakeLine(remake(), waiter);
        expect(answer).toEqual({ orderId: ORDER, fired: [REMAKE] });
        expect(db.created).toEqual([
            expect.objectContaining({
                id: REMAKE,
                orderId: ORDER,
                unitPrice: 0,
                quantity: 2,
                modifiers: [{ name: "Cheese", price: 0 }],
                note: "no onion",
                course: 2,
                seat: 3,
                station: "grill",
                status: "sent",
                remakeOf: LINE
            })
        ]);
        expect(db.audit).toHaveBeenCalledWith(expect.anything(), waiter, expect.objectContaining({ kind: "line.remake", subjectId: REMAKE, payload: expect.objectContaining({ reason: "Sent back", of: LINE }) }));
    });

    it("serves the remake as it is made at a station that only prints: its ticket is the whole step", async () => {
        const { prisma } = await import("@polaris/db");
        vi.mocked(prisma.hospitalityVenue.findUnique).mockResolvedValueOnce({ prepStep: true, prepMode: "print" } as never);
        const answer = await orders.remakeLine(remake(), waiter);
        expect(answer).toEqual({ orderId: ORDER, fired: [REMAKE] });
        expect(db.created).toEqual([expect.objectContaining({ id: REMAKE, station: "grill", status: "served", servedAt: expect.any(Date) })]);
    });

    it("a retry with the same id makes one remake and fires nothing again", async () => {
        await orders.remakeLine(remake(), waiter);
        const again = await orders.remakeLine(remake(), waiter);
        expect(again).toEqual({ orderId: ORDER, fired: [] });
        expect(db.created).toHaveLength(1);
        expect(db.audit).toHaveBeenCalledTimes(1);
    });

    it("refuses a line the kitchen does not have yet, or one voided", async () => {
        db.line = sentLine({ status: "pending" });
        await expect(orders.remakeLine(remake(), waiter)).rejects.toMatchObject({ key: "remake.notSent" });
        db.line = sentLine({ status: "void" });
        await expect(orders.remakeLine(remake(), waiter)).rejects.toMatchObject({ key: "remake.notSent" });
        expect(db.created).toHaveLength(0);
    });

    it("refuses on a closed check and needs a reason", async () => {
        db.order.status = "paid";
        await expect(orders.remakeLine(remake(), waiter)).rejects.toMatchObject({ key: "orders.closed" });
        expect(remakeInput.safeParse({ id: REMAKE, lineId: LINE, reason: "  " }).success).toBe(false);
    });
});

describe("hospitality move a line's seat", () => {
    beforeEach(reset);

    it("moves a sent line and records from and to", async () => {
        await orders.setLineSeat(lineSeatInput.parse({ lineId: LINE, seat: 1 }), waiter);
        expect(db.updated).toHaveBeenCalledWith({ where: { id: LINE }, data: { seat: 1 } });
        expect(db.audit).toHaveBeenCalledWith(expect.anything(), waiter, expect.objectContaining({ kind: "line.seat", payload: { from: 3, to: 1 } }));
        expect(db.publish).toHaveBeenCalledWith(expect.objectContaining({ topic: "orders" }));
    });

    it("the same seat again changes nothing", async () => {
        await orders.setLineSeat(lineSeatInput.parse({ lineId: LINE, seat: 3 }), waiter);
        expect(db.updated).not.toHaveBeenCalled();
    });

    it("refuses a voided line and a closed check, and bounds the seat", async () => {
        db.line = sentLine({ status: "void" });
        await expect(orders.setLineSeat({ lineId: LINE, seat: 1 }, waiter)).rejects.toMatchObject({ key: "orders.gone" });
        db.line = sentLine();
        db.order.status = "paid";
        await expect(orders.setLineSeat({ lineId: LINE, seat: 1 }, waiter)).rejects.toMatchObject({ key: "orders.closed" });
        expect(lineSeatInput.safeParse({ lineId: LINE, seat: -1 }).success).toBe(false);
        expect(lineSeatInput.safeParse({ lineId: LINE, seat: 100 }).success).toBe(false);
    });
});
