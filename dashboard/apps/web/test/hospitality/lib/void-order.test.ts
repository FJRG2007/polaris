/**
 * Closing a check that should not be there. Nothing sent and nothing paid:
 * anyone closes it, no approval asked. Something the kitchen has: a reason and
 * a manager (signed in, or a PIN on the same device), and the lines are voided.
 * A paid check is never voided. Closing twice changes nothing. Wrong PINs are
 * audited and, past five in ten minutes, refused without checking.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const ORDER = "0196f1d2-0000-7000-8000-0000000000c1";

const db = vi.hoisted(() => ({
    audit: vi.fn(async () => undefined),
    order: null as null | { id: string; venueId: string; status: string; lines: { status: string }[]; _count: { payments: number } },
    paymentsUnderLock: 0,
    linesVoided: vi.fn(async () => ({ count: 1 })),
    orderUpdated: vi.fn(async () => ({})),
    failures: 0,
    managers: [] as { id: string; name: string; role?: string; pinHash: string | null }[],
    canManage: false,
    voidApproval: true as boolean | null
}));

vi.mock("@polaris/db", () => {
    const tx = {
        hospitalityPayment: { count: vi.fn(async () => db.paymentsUnderLock) },
        hospitalityPrintJob: { create: vi.fn(async () => ({})) },
        hospitalityOrderLine: { findMany: vi.fn(async () => []), updateMany: db.linesVoided },
        hospitalityOrder: { update: db.orderUpdated }
    };
    return {
        Prisma: { DbNull: "DbNull", PrismaClientKnownRequestError: class extends Error {} },
        prisma: {
            hospitalityOrder: { findUnique: vi.fn(async () => db.order) },
            hospitalityShift: { findFirst: vi.fn(async () => ({ id: "0196f1d2-0000-7000-8000-0000000000s1" })) },
            hospitalityAuditEvent: { count: vi.fn(async () => db.failures) },
            hospitalityStaff: { findMany: vi.fn(async () => db.managers) },
            hospitalityVenue: { findUnique: vi.fn(async () => (db.voidApproval === null ? null : { voidApproval: db.voidApproval })) },
            $transaction: vi.fn(async (run: (t: unknown) => Promise<unknown>) => run(tx))
        }
    };
});
vi.mock("@polaris/app-host", () => ({
    host: { session: { requireUser: vi.fn(async () => ({ id: "u" })), sessionCan: vi.fn(async () => db.canManage) } }
}));
vi.mock("@polaris/core/link-password", () => ({ verifyLinkPassword: vi.fn(async (pin: string, hash: string) => hash === `hash:${pin}`) }));
vi.mock("@polaris-app/hospitality/src/lib/live", () => ({ publishHospitalityChange: vi.fn() }));
vi.mock("@polaris-app/hospitality/src/lib/audit", async (load) => ({ ...(await load<object>()), audit: db.audit, touchOrder: vi.fn(async () => undefined) }));

const orders = await import("@polaris-app/hospitality/src/lib/orders");
const { approver, voidApprover } = await import("@polaris-app/hospitality/src/lib/approval");
const { managerInput, voidInput, weakPin } = await import("@polaris-app/hospitality/src/model/order-schemas");

const waiter = { id: "u", name: "Ana" };
const device = { id: "0196f1d2-0000-7000-8000-0000000000d1", name: "Bar tablet", device: true, venueId: "v" };
const input = (patch: object = {}) => voidInput.parse({ orderId: ORDER, ...patch });

describe("hospitality void a check", () => {
    beforeEach(() => {
        db.order = { id: ORDER, venueId: "v", status: "open", lines: [], _count: { payments: 0 } };
        db.paymentsUnderLock = 0;
        db.failures = 0;
        db.canManage = false;
        db.managers = [{ id: "m1", name: "Lola", role: "manager", pinHash: "hash:2580" }];
        for (const f of [db.audit, db.linesVoided, db.orderUpdated]) f.mockClear();
    });

    it("anyone closes an empty check in one tap, no approval asked", async () => {
        const approve = vi.fn();
        await orders.voidOrder(input(), device, approve);
        expect(approve).not.toHaveBeenCalled();
        expect(db.orderUpdated).toHaveBeenCalledWith({ where: { id: ORDER }, data: expect.objectContaining({ status: "void", shiftId: "0196f1d2-0000-7000-8000-0000000000s1" }) });
        expect(db.audit).toHaveBeenCalledWith(expect.anything(), device, expect.objectContaining({ kind: "order.void", orderId: ORDER, payload: expect.objectContaining({ fired: 0, approvedBy: null }) }));
    });

    it("lines not sent yet need no approval either", async () => {
        db.order!.lines = [{ status: "pending" }, { status: "pending" }];
        const approve = vi.fn();
        await orders.voidOrder(input(), waiter, approve);
        expect(approve).not.toHaveBeenCalled();
        expect(db.linesVoided).toHaveBeenCalledWith({ where: { orderId: ORDER, status: { not: "void" } }, data: { status: "void" } });
    });

    it("sent lines need a reason, then a manager", async () => {
        db.order!.lines = [{ status: "sent" }, { status: "pending" }];
        const approve = vi.fn(async () => ({ id: "m1", name: "Lola", via: "pin" as const }));
        await expect(orders.voidOrder(input(), waiter, approve)).rejects.toMatchObject({ key: "orders.voidReason" });
        expect(approve).not.toHaveBeenCalled();
        await orders.voidOrder(input({ reason: "  Wrong table  " }), waiter, approve);
        expect(approve).toHaveBeenCalledWith("v");
        expect(db.audit).toHaveBeenCalledWith(expect.anything(), waiter, expect.objectContaining({
            kind: "order.void",
            payload: expect.objectContaining({ reason: "Wrong table", fired: 1, approvedBy: { id: "m1", name: "Lola", via: "pin" } })
        }));
    });

    it("a refused approval voids nothing", async () => {
        db.order!.lines = [{ status: "ready" }];
        const approve = approver(device, undefined);
        await expect(orders.voidOrder(input({ reason: "Left" }), device, approve)).rejects.toMatchObject({ key: "approval.needed" });
        expect(db.orderUpdated).not.toHaveBeenCalled();
        expect(db.audit).not.toHaveBeenCalled();
    });

    it("never voids a check with a payment, even one taken a moment ago", async () => {
        db.order!._count.payments = 1;
        await expect(orders.voidOrder(input(), waiter, vi.fn())).rejects.toMatchObject({ key: "orders.voidPaid" });
        db.order!._count.payments = 0;
        db.paymentsUnderLock = 1;
        await expect(orders.voidOrder(input(), waiter, vi.fn())).rejects.toMatchObject({ key: "orders.voidPaid" });
        expect(db.orderUpdated).not.toHaveBeenCalled();
    });

    it("closing twice (a retry) changes nothing; a paid check is refused", async () => {
        db.order!.status = "void";
        await orders.voidOrder(input(), waiter, vi.fn());
        expect(db.orderUpdated).not.toHaveBeenCalled();
        db.order!.status = "paid";
        await expect(orders.voidOrder(input(), waiter, vi.fn())).rejects.toMatchObject({ key: "orders.closed" });
    });

    it("a linked device cannot close another venue's check", async () => {
        await expect(orders.voidOrder(input(), { ...device, venueId: "other" }, vi.fn())).rejects.toMatchObject({ key: "orders.gone" });
    });
});

describe("hospitality manager approval", () => {
    beforeEach(() => {
        db.failures = 0;
        db.canManage = false;
        db.managers = [{ id: "m1", name: "Lola", role: "manager", pinHash: "hash:2580" }];
        db.audit.mockClear();
    });

    it("a signed-in manager approves their own step", async () => {
        db.canManage = true;
        await expect(approver(waiter, undefined)("v")).resolves.toEqual({ id: "u", name: "Ana", via: "account" });
    });

    it("a device is never a manager account: it needs a PIN", async () => {
        db.canManage = true;
        await expect(approver(device, undefined)("v")).rejects.toMatchObject({ key: "approval.needed" });
    });

    it("a manager's PIN approves, naming the manager", async () => {
        await expect(approver(device, "2580")("v")).resolves.toEqual({ id: "m1", name: "Lola", via: "pin" });
    });

    it("a wrong PIN is refused and audited; five in ten minutes lock it", async () => {
        await expect(approver(device, "1111")("v")).rejects.toMatchObject({ key: "approval.wrongPin" });
        expect(db.audit).toHaveBeenCalledWith(expect.anything(), device, expect.objectContaining({ kind: "approval.fail", payload: { by: device.id } }));
        db.failures = 5;
        // Even the right PIN waits: guessing cannot go on.
        await expect(approver(device, "2580")("v")).rejects.toMatchObject({ key: "approval.locked" });
    });

    it("says so when no manager has a PIN yet", async () => {
        db.managers = [];
        await expect(approver(device, "2580")("v")).rejects.toMatchObject({ key: "approval.noManagers" });
    });

    it("refuses PINs anyone would try first", () => {
        for (const pin of ["0000", "1234", "9876", "12345678", "12a4"]) expect(weakPin(pin)).toBe(true);
        expect(weakPin("12")).toBeNull();
        for (const pin of ["2580", "1357", "90210"]) expect(weakPin(pin)).toBe(false);
        expect(managerInput.safeParse({ venueId: ORDER, name: "Lola", pin: "1234" }).success).toBe(false);
        expect(managerInput.safeParse({ venueId: ORDER, name: "Lola", pin: "2580" }).success).toBe(true);
    });
});

describe("hospitality void approval setting", () => {
    beforeEach(() => {
        db.failures = 0;
        db.canManage = false;
        db.managers = [{ id: "m1", name: "Lola", role: "manager", pinHash: "hash:2580" }];
        db.audit.mockClear();
    });

    it("asks a manager's PIN where the venue has it on, as every venue did before the setting", async () => {
        db.voidApproval = true;
        await expect(voidApprover(device, undefined)("v")).rejects.toThrow("approval.needed");
        await expect(voidApprover(device, "2580")("v")).resolves.toEqual({ id: "m1", name: "Lola", via: "pin" });
    });

    it("takes the reason alone where it is off, and records who voided", async () => {
        db.voidApproval = false;
        await expect(voidApprover(device, undefined)("v")).resolves.toEqual({ id: device.id, name: "Bar tablet", via: "self" });
    });
});
