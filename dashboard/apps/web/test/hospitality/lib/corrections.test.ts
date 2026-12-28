/**
 * Undoing a checkout mistake on a check still open. A payment taken on the
 * wrong table or the wrong way is voided: nothing is deleted, a refund row of
 * kind "void" names it, the money goes back the way it came, the check owes it
 * again, a payment from a shift already closed is corrected in today's, and a
 * gift card gets its balance back. Always a reason and a manager, once per
 * payment (a retry is a no-op), audited with who, when and why. A bill asked
 * for goes back to an open check the same way. The shift report counts the
 * voids apart from refunds.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const PAY = "0196f1d2-0000-7000-8000-0000000000a1";
const VOID = "0196f1d2-0000-7000-8000-0000000000a2";
const ORDER = "0196f1d2-0000-7000-8000-0000000000c1";
const TODAY = "0196f1d2-0000-7000-8000-0000000000b2";
const OLD = "0196f1d2-0000-7000-8000-0000000000b1";

type Row = Record<string, unknown>;

const db = vi.hoisted(() => ({
    payment: null as null | Row,
    order: null as null | Row,
    shift: { id: "0196f1d2-0000-7000-8000-0000000000b2" } as null | { id: string },
    oldShiftClosed: true,
    existingVoid: null as null | { id: string },
    refunds: [] as Row[],
    updates: [] as Row[],
    audit: vi.fn(async (..._args: unknown[]) => undefined),
    credit: vi.fn(async (..._args: unknown[]) => undefined),
    touch: vi.fn(async (..._args: unknown[]) => undefined)
}));

vi.mock("@polaris/db", () => {
    const client = {
        hospitalityRefund: {
            findFirst: vi.fn(async () => db.existingVoid),
            create: vi.fn(async ({ data }: { data: Row }) => (db.refunds.push(data), data))
        },
        hospitalityOrder: {
            findUniqueOrThrow: vi.fn(async () => db.order),
            findUnique: vi.fn(async () => db.order),
            update: vi.fn(async ({ data }: { data: Row }) => (db.updates.push(data), data))
        }
    };
    return {
        Prisma: { DbNull: "DbNull", PrismaClientKnownRequestError: class extends Error {} },
        prisma: {
            ...client,
            hospitalityPayment: { findUnique: vi.fn(async () => db.payment) },
            hospitalityShift: { updateMany: vi.fn(async () => ({ count: 1 })),
                findFirst: vi.fn(async () => (db.oldShiftClosed ? { id: OLD } : null))
            },
            $transaction: vi.fn(async (run: (t: unknown) => Promise<unknown>) => run({ ...client, hospitalityShift: { updateMany: vi.fn(async () => ({ count: 1 })) }, }))
        }
    };
});
vi.mock("@polaris-app/hospitality/src/lib/live", () => ({ publishHospitalityChange: vi.fn() }));
vi.mock("@polaris-app/hospitality/src/lib/till", () => ({
    openShift: vi.fn(async () => db.shift)
}));
vi.mock("@polaris-app/hospitality/src/lib/gift-cards", () => ({ creditGiftCards: db.credit }));
vi.mock("@polaris-app/hospitality/src/lib/audit", async (load) => ({
    ...(await load<object>()),
    audit: db.audit,
    touchOrder: db.touch
}));

const corrections = await import("@polaris-app/hospitality/src/lib/corrections");
const { voidPaymentInput, reopenBillInput } =
    await import("@polaris-app/hospitality/src/model/till-schemas");
const { shiftReport, expectedCash } = await import("@polaris-app/hospitality/src/model/cash");
const { HospitalityRefusal } = await import("@polaris-app/hospitality/src/lib/outcome");

const waiter = { id: "u", name: "Ana", venueId: "v" } as never;
const manager = { id: "m1", name: "Lola", via: "account" as const };
const approve = vi.fn(async () => manager);
const input = (patch: object = {}) =>
    voidPaymentInput.parse({ id: VOID, paymentId: PAY, reason: "Wrong table", ...patch });

function setOrder(patch: Row = {}) {
    db.order = {
        id: ORDER,
        venueId: "v",
        status: "open",
        ticketNo: "T1",
        taxIncluded: true,
        serviceBp: 0,
        discount: null,
        lines: [],
        payments: [],
        ...patch
    };
}

describe("hospitality corrections - void a payment", () => {
    beforeEach(() => {
        db.payment = {
            id: PAY,
            orderId: ORDER,
            shiftId: TODAY,
            method: "cash",
            accountId: null,
            amount: 1500,
            tip: 100,
            lineIds: [],
            byName: "Ana",
            voided: null,
            order: { venueId: "v", status: "open", ticketNo: "T1" }
        };
        setOrder();
        db.shift = { id: TODAY };
        db.oldShiftClosed = true;
        db.existingVoid = null;
        db.refunds.length = 0;
        db.updates.length = 0;
        for (const f of [db.audit, db.credit, db.touch, approve]) f.mockClear();
    });

    it("writes a void row naming the payment, with the reason and the manager, and audits it", async () => {
        await corrections.voidPayment(input({ note: "Table 4 was meant" }), waiter, approve);
        expect(approve).toHaveBeenCalledWith("v");
        expect(db.refunds).toHaveLength(1);
        expect(db.refunds[0]).toMatchObject({
            id: VOID,
            orderId: ORDER,
            kind: "void",
            method: "cash",
            amount: 1500,
            tip: 100,
            paymentId: PAY,
            reason: "Wrong table",
            approvedById: "m1",
            approvedByName: "Lola",
            byName: "Ana",
            shiftId: TODAY
        });
        expect(db.audit).toHaveBeenCalledWith(
            expect.anything(),
            expect.anything(),
            expect.objectContaining({
                kind: "payment.void",
                orderId: ORDER,
                subjectId: PAY,
                payload: expect.objectContaining({
                    reason: "Wrong table",
                    note: "Table 4 was meant",
                    afterClose: false,
                    approvedBy: { id: "m1", name: "Lola", via: "account" }
                })
            })
        );
    });

    it("a retry with the same ids voids once", async () => {
        db.existingVoid = { id: VOID };
        await corrections.voidPayment(input(), waiter, approve);
        expect(db.refunds).toHaveLength(0);
        expect(db.audit).not.toHaveBeenCalled();
    });

    it("a payment already voided answers what is owed and writes nothing", async () => {
        (db.payment as Row).voided = { id: "x" };
        await corrections.voidPayment(input(), waiter, approve);
        expect(approve).not.toHaveBeenCalled();
        expect(db.refunds).toHaveLength(0);
    });

    it("the check owes it again: what is owed counts only the payments that stand", async () => {
        setOrder({
            lines: [
                {
                    id: "l1",
                    unitPrice: 1500,
                    quantity: 1,
                    modifiers: [],
                    discount: null,
                    status: "served",
                    taxRateBp: 1000
                }
            ]
        });
        const { due } = await corrections.voidPayment(input(), waiter, approve);
        expect(due).toBe(1500);
    });

    it("a payment from a closed shift is corrected in today's and says so", async () => {
        (db.payment as Row).shiftId = OLD;
        await corrections.voidPayment(input(), waiter, approve);
        expect(db.refunds[0]).toMatchObject({ shiftId: TODAY });
        expect(db.audit).toHaveBeenCalledWith(
            expect.anything(),
            expect.anything(),
            expect.objectContaining({
                payload: expect.objectContaining({ afterClose: true, paidInShift: OLD })
            })
        );
    });

    it("a gift card payment puts the balance back on the card", async () => {
        (db.payment as Row).method = "giftCard";
        await corrections.voidPayment(input(), waiter, approve);
        expect(db.credit).toHaveBeenCalledWith(
            expect.anything(),
            ORDER,
            1500,
            VOID,
            expect.anything()
        );
    });

    it("refuses a paid check (reopen it instead), no till open, and a payment that is gone", async () => {
        (db.payment as Row).order = { venueId: "v", status: "paid", ticketNo: "T1" };
        await expect(corrections.voidPayment(input(), waiter, approve)).rejects.toMatchObject({
            key: "correction.checkClosed"
        });
        (db.payment as Row).order = { venueId: "v", status: "open", ticketNo: "T1" };
        db.shift = null;
        await expect(corrections.voidPayment(input(), waiter, approve)).rejects.toMatchObject({
            key: "till.noShift"
        });
        db.payment = null;
        await expect(corrections.voidPayment(input(), waiter, approve)).rejects.toBeInstanceOf(
            HospitalityRefusal
        );
        expect(db.refunds).toHaveLength(0);
    });

    it("writes nothing when the manager is refused", async () => {
        const refuse = vi.fn(async () => {
            throw new HospitalityRefusal("approval.needed");
        });
        await expect(
            corrections.voidPayment(input(), waiter, refuse as never)
        ).rejects.toMatchObject({ key: "approval.needed" });
        expect(db.refunds).toHaveLength(0);
        expect(db.audit).not.toHaveBeenCalled();
    });

    it("needs a reason", () => {
        expect(voidPaymentInput.safeParse({ id: VOID, paymentId: PAY, reason: " " }).success).toBe(
            false
        );
        expect(
            voidPaymentInput.safeParse({ id: VOID, paymentId: PAY, reason: "Wrong table" }).success
        ).toBe(true);
    });
});

describe("hospitality corrections - bill back to open", () => {
    beforeEach(() => {
        setOrder({ status: "billed" });
        db.updates.length = 0;
        for (const f of [db.audit, db.touch, approve]) f.mockClear();
    });

    it("reopens a billed check with a manager and audits who and why", async () => {
        await corrections.reopenBill(
            reopenBillInput.parse({ orderId: ORDER, reason: "Wants dessert", version: 3 }),
            waiter,
            approve
        );
        expect(db.touch).toHaveBeenCalledWith(expect.anything(), ORDER, expect.anything(), 3);
        expect(db.updates).toEqual([{ status: "open" }]);
        expect(db.audit).toHaveBeenCalledWith(
            expect.anything(),
            expect.anything(),
            expect.objectContaining({
                kind: "order.unbilled",
                payload: expect.objectContaining({
                    reason: "Wants dessert",
                    approvedBy: expect.objectContaining({ name: "Lola" })
                })
            })
        );
    });

    it("an open check changes nothing and asks nobody; a paid one is refused", async () => {
        setOrder({ status: "open" });
        await corrections.reopenBill(
            reopenBillInput.parse({ orderId: ORDER, reason: "x" }),
            waiter,
            approve
        );
        expect(approve).not.toHaveBeenCalled();
        expect(db.updates).toHaveLength(0);
        setOrder({ status: "paid" });
        await expect(
            corrections.reopenBill(
                reopenBillInput.parse({ orderId: ORDER, reason: "x" }),
                waiter,
                approve
            )
        ).rejects.toMatchObject({ key: "orders.closed" });
    });
});

describe("hospitality corrections - the shift report", () => {
    it("counts a voided cash payment apart from refunds and back out of the drawer", () => {
        const report = shiftReport({
            float: 1000,
            orders: [],
            moves: [],
            payments: [{ method: "cash", amount: 1500, rounding: 0, tip: 0, tendered: 1500 }],
            refunds: [{ kind: "void", method: "cash", amount: 1500, tip: 0 }]
        } as never);
        expect(report.voidedPayments).toEqual({ count: 1, amount: 1500 });
        expect(report.expected).toBe(1000);
    });

    it("leaves a voided payment out of the tips, rounding and driver takings", () => {
        const charged = {
            method: "card",
            amount: 1500,
            rounding: 0,
            tip: 200,
            staff: "Ana",
            driver: "Leo"
        };
        const report = shiftReport({
            float: 0,
            orders: [],
            moves: [],
            payments: [
                charged,
                charged,
                { method: "cash", amount: 995, rounding: 5, tip: 0, tendered: 1000 },
                { method: "cash", amount: 995, rounding: 5, tip: 0, tendered: 1000 }
            ],
            refunds: [
                {
                    kind: "void",
                    method: "card",
                    amount: 1500,
                    tip: 200,
                    staff: "Ana",
                    driver: "Leo"
                },
                { kind: "void", method: "cash", amount: 995, tip: 0, rounding: 5 }
            ]
        } as never);
        expect(report.tips).toBe(200);
        expect(report.tipsRefunded).toBe(0);
        expect(report.tipSplit.amount).toBe(200);
        expect(report.tipsBy).toEqual([{ name: "Ana", amount: 200, count: 1 }]);
        expect(report.tipsByMethod).toEqual([{ method: "card", amount: 200 }]);
        expect(report.tipsCard).toBe(200);
        expect(report.rounding).toBe(5);
        expect(report.drivers).toEqual([{ name: "Leo", deliveries: 1, cash: 0, card: 1700 }]);
    });

    it("expectedCash takes a void out of the drawer like a refund", () => {
        const cash = expectedCash(
            1000,
            [{ method: "cash", amount: 1500, rounding: 0, tip: 0, tendered: 1500 }] as never,
            [],
            [],
            [{ kind: "void", method: "cash", amount: 1500 }] as never
        );
        expect(cash).toBe(1000);
    });
});
