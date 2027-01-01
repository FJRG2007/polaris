/**
 * Moving a check to a table in another area. A move that would change prices
 * is refused with `orders.pricesChange` and writes nothing unless the screen
 * showed the difference first (`confirmed`). Moves never wait in the offline
 * queue: a move sent from a stale screen - or replayed by a queue holding one -
 * gets that same refusal, is dropped from the queue and said once, never
 * retried into a price nobody saw.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const TERRACE = "0196f1d2-0000-7000-8000-0000000000a2";

const db = vi.hoisted(() => ({
    transaction: vi.fn(async (run: (tx: unknown) => Promise<unknown>) => run(db.tx)),
    tx: {
        hospitalityOrder: { update: vi.fn(async () => ({})), findUnique: vi.fn(async () => null) },
        hospitalityPayment: { findMany: vi.fn(async () => []) }, hospitalityOrderLine: { findMany: vi.fn(async () => []), updateMany: vi.fn(async () => ({ count: 1 })) }
    },
    lines: [] as Array<Record<string, unknown>>
}));

vi.mock("@polaris/db", () => ({
    Prisma: { DbNull: null, PrismaClientKnownRequestError: class extends Error {} },
    prisma: {
        hospitalityOrder: {
            findUnique: vi.fn(async () => ({ id: "o-1", venueId: "v", status: "open", taxIncluded: true, tableId: "t-in", serviceBp: 0 })),
            findFirst: vi.fn(async () => null)
        },
        // t-in is in the venue's own prices; t-out is on the terrace.
        hospitalityTable: {
            findFirst: vi.fn(async () => ({ id: "t-out" })),
            findUnique: vi.fn(async ({ where }: { where: { id: string } }) => ({ room: { areaId: where.id === "t-out" ? TERRACE : null } }))
        },
        hospitalityArea: { findUnique: vi.fn(async () => ({ id: TERRACE, menuMode: "shared", surchargeKind: "percent", surchargeValue: 1000, minimumSpend: 0 })) },
        hospitalityOrderLine: { findMany: vi.fn(async () => db.lines) },
        hospitalityProduct: { findMany: vi.fn(async () => [{ id: "p-beer", price: 250, available: true, areaId: null }]) },
        hospitalityPriceOverride: { findMany: vi.fn(async () => []) },
        hospitalityAreaOverride: { findMany: vi.fn(async () => [{ productId: "p-beer", price: 300, available: null, listed: true }]) },
        $transaction: db.transaction
    }
}));
vi.mock("@polaris-app/hospitality/src/lib/live", () => ({ publishHospitalityChange: vi.fn() }));
vi.mock("@polaris-app/hospitality/src/lib/audit", async (load) => ({ ...(await load<object>()), audit: vi.fn(async () => undefined), touchOrder: vi.fn(async () => undefined) }));

const orders = await import("@polaris-app/hospitality/src/lib/orders");
const { enqueue, flush, memoryStore } = await import("@polaris-app/hospitality/src/model/offline-queue");
const waiter = { id: "u", name: "Ana" };
const line = (id: string, sentAt: Date | null) => ({ id, productId: "p-beer", name: "Caña", unitPrice: 250, quantity: 2, modifiers: [], discount: null, status: sentAt ? "sent" : "pending", sentAt, surcharge: 0, remakeOf: null });

describe("hospitality move to another area", () => {
    beforeEach(() => {
        db.transaction.mockClear();
        db.tx.hospitalityOrderLine.updateMany.mockClear();
        db.lines = [line("l-pending", null), line("l-sent", new Date())];
    });

    it("previews the unsent line at the terrace price plus its surcharge, and keeps the sent one", async () => {
        const preview = await orders.previewMove("o-1", "t-out", waiter);
        // 2 x 3.00 + 10 % = 6.60, from 5.00.
        expect(preview.changes).toEqual([expect.objectContaining({ lineId: "l-pending", before: 500, after: 660, unitPrice: 300, surcharge: 60 })]);
        expect(preview.difference).toBe(160);
        expect(preview.keptSent).toBe(1);
    });

    it("refuses an unconfirmed move that changes prices and writes nothing", async () => {
        await expect(orders.moveOrder("o-1", "t-out", waiter)).rejects.toMatchObject({ key: "orders.pricesChange" });
        expect(db.transaction).not.toHaveBeenCalled();
    });

    it("moves and reprices only the unsent line once confirmed", async () => {
        await expect(orders.moveOrder("o-1", "t-out", waiter, undefined, true)).resolves.toBe("o-1");
        expect(db.transaction).toHaveBeenCalledOnce();
        expect(db.tx.hospitalityOrderLine.updateMany).toHaveBeenCalledWith({ where: { id: "l-pending", status: "pending", sentAt: null }, data: { unitPrice: 300, surcharge: 60 } });
    });

    it("a move replayed from a queue gets the refusal once and leaves the queue", async () => {
        const store = memoryStore();
        await enqueue(store, { id: "move-1", kind: "move", payload: { orderId: "o-1", tableId: "t-out" }, queuedAt: 1 });
        const send = vi.fn(async () => {
            try {
                await orders.moveOrder("o-1", "t-out", waiter);
                return { status: "ok" as const };
            } catch (caught) {
                return { status: "refused" as const, error: (caught as { key: string }).key };
            }
        });
        const first = await flush(store, send);
        expect(first).toMatchObject({ sent: 0, left: 0, refused: [{ error: "orders.pricesChange" }] });
        // Nothing left to replay into a price nobody confirmed.
        expect(await flush(store, send)).toMatchObject({ sent: 0, left: 0, refused: [] });
        expect(send).toHaveBeenCalledOnce();
        expect(db.transaction).not.toHaveBeenCalled();
    });
});
