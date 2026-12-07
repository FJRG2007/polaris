/**
 * The note on a whole check. It is written freely while nothing on the check
 * has gone out; once a line was sent the tickets carry it as it was, so a
 * change is refused instead of leaving screens and paper disagreeing. Saving
 * the same note again stays a no-op, so a replay after the send is harmless.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const ORDER = "0196f1d2-0000-7000-8000-0000000000c1";

const db = vi.hoisted(() => ({
    stored: { note: "", noteTarget: "all" } as { note: string; noteTarget: string },
    sentLines: 0,
    orderUpdated: vi.fn(async () => ({})),
    audit: vi.fn(async () => undefined)
}));

vi.mock("@polaris/db", () => {
    const tx = { hospitalityOrder: { update: db.orderUpdated } };
    return {
        Prisma: { DbNull: "DbNull", PrismaClientKnownRequestError: class extends Error {} },
        prisma: {
            hospitalityOrder: {
                findUnique: vi.fn(async () => ({ id: ORDER, venueId: "v", status: "open", taxIncluded: true, tableId: null, areaId: null, serviceBp: 0, channel: "dine_in" })),
                findUniqueOrThrow: vi.fn(async () => db.stored)
            },
            hospitalityOrderLine: { count: vi.fn(async () => db.sentLines) },
            $transaction: vi.fn(async (run: (t: unknown) => Promise<unknown>) => run(tx))
        }
    };
});
vi.mock("@polaris/app-host", () => ({ host: { session: { requireUser: vi.fn(async () => ({ id: "u" })), sessionCan: vi.fn(async () => false) } } }));
vi.mock("@polaris-app/hospitality/src/lib/live", () => ({ publishHospitalityChange: vi.fn() }));
vi.mock("@polaris-app/hospitality/src/lib/audit", async (load) => ({ ...(await load<object>()), audit: db.audit, touchOrder: vi.fn(async () => undefined) }));

const orders = await import("@polaris-app/hospitality/src/lib/orders");
const { orderNoteInput } = await import("@polaris-app/hospitality/src/model/order-schemas");

const waiter = { id: "u", name: "Ana" };
const input = (note: string, target = "kitchen") => orderNoteInput.parse({ orderId: ORDER, note, target });

describe("hospitality whole-check note", () => {
    beforeEach(() => {
        db.stored = { note: "", noteTarget: "all" };
        db.sentLines = 0;
        db.orderUpdated.mockClear();
        db.audit.mockClear();
    });

    it("saves the note while nothing on the check has gone out", async () => {
        await orders.setOrderNote(input("Birthday, no rush"), waiter);
        expect(db.orderUpdated).toHaveBeenCalledWith({ where: { id: ORDER }, data: expect.objectContaining({ note: "Birthday, no rush", noteTarget: "kitchen" }) });
        expect(db.audit).toHaveBeenCalledWith(expect.anything(), waiter, expect.objectContaining({ kind: "order.note" }));
    });

    it("refuses a change once a line was sent, and writes nothing", async () => {
        db.stored = { note: "Birthday, no rush", noteTarget: "kitchen" };
        db.sentLines = 2;
        await expect(orders.setOrderNote(input("Allergy at seat 2"), waiter)).rejects.toMatchObject({ message: "orders.noteSent" });
        await expect(orders.setOrderNote(input("", "all"), waiter)).rejects.toMatchObject({ message: "orders.noteSent" });
        expect(db.orderUpdated).not.toHaveBeenCalled();
    });

    it("lets a replay of the same note through after the send, changing nothing", async () => {
        db.stored = { note: "Birthday, no rush", noteTarget: "kitchen" };
        db.sentLines = 2;
        await expect(orders.setOrderNote(input("Birthday, no rush"), waiter)).resolves.toBeUndefined();
        expect(db.orderUpdated).not.toHaveBeenCalled();
    });
});
