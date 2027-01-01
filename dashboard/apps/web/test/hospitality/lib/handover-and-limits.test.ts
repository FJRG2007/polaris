/**
 * Service S3: tables handed to another waiter with the server's name and an
 * audit per check, a sent line that comes off says why and needs a manager, and the discount caps
 * per role decide who may give how much.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const VENUE = "0196f1d2-0000-7000-8000-0000000000a1";
const A = "0196f1d2-0000-7000-8000-0000000000b1";
const B = "0196f1d2-0000-7000-8000-0000000000b2";
const STAFF = "0196f1d2-0000-7000-8000-0000000000c1";

const db = vi.hoisted(() => ({
    audit: vi.fn(async () => undefined),
    touch: vi.fn(async () => undefined),
    orders: [] as Array<{ id: string; waiterId: string | null; staffId: string | null; waiterName: string }>,
    staff: null as { id: string; name: string } | null,
    line: null as Record<string, unknown> | null,
    update: vi.fn(async () => ({}))
}));

vi.mock("@polaris/db", () => {
    const client = {
        hospitalityOrder: {
            findMany: vi.fn(async () => db.orders),
            findFirst: vi.fn(async () => ({ waiterName: "Luis" })),
            findUnique: vi.fn(async () => ({ id: "o", venueId: VENUE, status: "open", payments: [], lines: [] })),
            update: db.update
        },
        hospitalityStaff: { findFirst: vi.fn(async () => db.staff) },
        hospitalityPromotion: { findMany: vi.fn(async () => []) },
        hospitalityVenue: { findUnique: vi.fn(async () => null) },
        hospitalityProduct: { findMany: vi.fn(async () => []) },
        hospitalityPayment: { findMany: vi.fn(async () => []) }, hospitalityPrintJob: { create: vi.fn(async () => ({})) }, hospitalityOrderLine: { findMany: vi.fn(async () => [db.line]), findUnique: vi.fn(async () => db.line), update: vi.fn(async () => ({})), delete: vi.fn(async () => ({})) },
        $transaction: vi.fn(async (run: (tx: unknown) => Promise<unknown>) => run(client))
    };
    return { Prisma: { DbNull: "DbNull", PrismaClientKnownRequestError: class extends Error {} }, prisma: client };
});
vi.mock("@polaris-app/hospitality/src/lib/live", () => ({ publishHospitalityChange: vi.fn() }));
vi.mock("@polaris-app/hospitality/src/lib/audit", async (load) => ({ ...(await load<object>()), audit: db.audit, touchOrder: db.touch }));

const orders = await import("@polaris-app/hospitality/src/lib/orders");
const { discountShare, mayGive, readLimits } = await import("@polaris-app/hospitality/src/model/discount-limits");
const { reasonList } = await import("@polaris-app/hospitality/src/model/schemas");
const { handoverInput, managerInput } = await import("@polaris-app/hospitality/src/model/order-schemas");

const actor = { id: "0196f1d2-0000-7000-8000-0000000000d1", name: "Ana" };

describe("hospitality hand-over", () => {
    beforeEach(() => {
        db.audit.mockClear();
        db.update.mockClear();
        db.touch.mockClear();
    });

    it("gives every open check to a staff profile under the server's name, one audit each", async () => {
        db.staff = { id: STAFF, name: "Marta" };
        db.orders = [
            { id: A, waiterId: "x", staffId: null, waiterName: "Luis" },
            { id: B, waiterId: "x", staffId: null, waiterName: "Luis" }
        ];
        const moved = await orders.reassignOrders({ venueId: VENUE, orderIds: [A, B], to: { kind: "staff", id: STAFF } }, actor);
        expect(moved).toBe(2);
        expect(db.update).toHaveBeenCalledWith({ where: { id: A }, data: { waiterId: null, staffId: STAFF, waiterName: "Marta" } });
        expect(db.touch).toHaveBeenCalledTimes(2);
        expect(db.audit).toHaveBeenCalledWith(expect.anything(), actor, expect.objectContaining({ kind: "order.handover", orderId: B }));
    });

    it("changes nothing when the check already has that waiter, and refuses someone not on staff", async () => {
        db.orders = [{ id: A, waiterId: actor.id, staffId: null, waiterName: "Ana" }];
        expect(await orders.reassignOrders({ venueId: VENUE, orderIds: [A], to: { kind: "me" } }, actor)).toBe(0);
        expect(db.audit).not.toHaveBeenCalled();
        db.staff = null;
        await expect(orders.reassignOrders({ venueId: VENUE, orderIds: [A], to: { kind: "staff", id: STAFF } }, actor)).rejects.toThrow("handover.gone");
    });

    it("validates the target and bounds the checks", () => {
        expect(handoverInput.safeParse({ venueId: VENUE, orderIds: [A], to: { kind: "staff" } }).success).toBe(false);
        expect(handoverInput.safeParse({ venueId: VENUE, orderIds: [], to: { kind: "me" } }).success).toBe(false);
        expect(handoverInput.safeParse({ venueId: VENUE, orderIds: [A], to: { kind: "me", name: "Forged" } }).data?.to).toEqual({ kind: "me" });
    });
});

describe("hospitality void reasons", () => {
    beforeEach(() => db.audit.mockClear());

    it("asks why a sent line comes off and has a manager sign it; a pending one just goes", async () => {
        const approve = vi.fn(async () => ({ id: "m-1", name: "Marta", via: "pin" as const }));
        db.line = { id: "l", orderId: "o", status: "sent", createdAt: new Date(), sentAt: new Date(), readyAt: null };
        await expect(orders.removeLine("l", actor, undefined, "  ", approve)).rejects.toThrow("orders.lineReason");
        await expect(orders.removeLine("l", actor, undefined, "Wrong item")).rejects.toThrow("approval.needed");
        expect(db.audit).not.toHaveBeenCalled();
        await orders.removeLine("l", actor, undefined, "Wrong item", approve);
        expect(approve).toHaveBeenCalledWith(VENUE);
        expect(db.audit).toHaveBeenCalledWith(
            expect.anything(),
            actor,
            expect.objectContaining({ kind: "line.remove", payload: expect.objectContaining({ reason: "Wrong item", approvedBy: { id: "m-1", name: "Marta", via: "pin" } }) })
        );
        db.line = { ...db.line, status: "pending" };
        approve.mockClear();
        // Nothing a station had: no VOID paper to print.
        await expect(orders.removeLine("l", actor)).resolves.toBeNull();
        expect(approve).not.toHaveBeenCalled();
    });

    it("never lets a refused approval take a sent line off", async () => {
        db.line = { id: "l", orderId: "o", status: "sent", createdAt: new Date(), sentAt: new Date(), readyAt: null };
        const refuse = vi.fn(async () => {
            throw new Error("approval.wrongPin");
        });
        await expect(orders.removeLine("l", actor, undefined, "Wrong item", refuse)).rejects.toThrow("approval.wrongPin");
        expect(db.audit).not.toHaveBeenCalled();
    });

    it("keeps a venue's list trimmed, without repeats, at most 12", () => {
        expect(reasonList.parse([" Late ", "late", "Cold"])).toEqual(["Late", "Cold"]);
        expect(reasonList.safeParse(Array.from({ length: 13 }, (_, i) => `R${i}`)).success).toBe(false);
        expect(reasonList.safeParse([""]).success).toBe(false);
    });
});

describe("hospitality discount caps", () => {
    const limits = readLimits({ waiter: 1000, cashier: 2500, bar: "x" });

    it("reads stored caps total and measures an amount against what it comes off", () => {
        expect(limits).toEqual({ waiter: 1000, bar: 0, cashier: 2500 });
        expect(readLimits(null)).toEqual({ waiter: 0, bar: 0, cashier: 0 });
        expect(discountShare({ kind: "amount", value: 301 }, 3000)).toBe(1004);
        expect(discountShare({ kind: "percent", value: 500 }, 0)).toBe(500);
        expect(discountShare({ kind: "amount", value: 100 }, 0)).toBe(10_000);
    });

    it("lets each role give up to its cap, a manager anything, and nobody anything with no caps", () => {
        expect(mayGive("waiter", 1000, limits)).toBe(true);
        expect(mayGive("waiter", 1001, limits)).toBe(false);
        expect(mayGive("cashier", 2500, limits)).toBe(true);
        expect(mayGive("bar", 1, limits)).toBe(false);
        expect(mayGive("manager", 10_000, readLimits(null))).toBe(true);
    });

    it("adds a manager when an older screen sends no role", () => {
        expect(managerInput.parse({ venueId: VENUE, name: "Eva", pin: "4825" }).role).toBe("manager");
        expect(managerInput.safeParse({ venueId: VENUE, name: "Eva", pin: "4825", role: "kitchen" }).success).toBe(false);
    });
});
