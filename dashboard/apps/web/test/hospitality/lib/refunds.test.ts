/**
 * After the check is paid. A refund gives back at most what was paid that
 * way, a line once, always with a manager, in the open shift; a retry gives
 * back once. Reopening gives back everything left, per method, and copies the
 * lines (never back to the kitchen) onto a new check or the one open at the
 * table. A walk-out closes the check with what was not paid as a loss. The
 * shift report subtracts refunds (cash ones from the drawer) and lists the
 * walk-outs.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const ORDER = "0196f1d2-0000-7000-8000-0000000000c1";
const NEW = "0196f1d2-0000-7000-8000-0000000000c2";
const LIVE_ORDER = "0196f1d2-0000-7000-8000-0000000000c3";
const R1 = "0196f1d2-0000-7000-8000-0000000000e1";
const L1 = "0196f1d2-0000-7000-8000-0000000000f1";
const L2 = "0196f1d2-0000-7000-8000-0000000000f2";

type Row = Record<string, unknown>;

const db = vi.hoisted(() => ({
    order: null as null | Row,
    shift: { id: "0196f1d2-0000-7000-8000-0000000000s1" } as null | { id: string },
    refunds: [] as Row[],
    created: [] as Row[],
    lines: [] as Row[],
    reopened: null as null | { id: string },
    liveAtTable: null as null | { id: string },
    updates: [] as Row[],
    canManage: true,
    audit: vi.fn(async () => undefined),
    tellManagers: vi.fn(async () => undefined),
    printRefund: vi.fn(async () => "printed" as const),
    rectify: vi.fn(async (..._args: unknown[]) => null as string | null),
    takeStock: vi.fn(async () => undefined)
}));

vi.mock("@polaris/db", () => {
    const client = {
        hospitalityOrder: {
            findUnique: vi.fn(async () => db.order),
            findUniqueOrThrow: vi.fn(async () => ({ ...db.order, refunds: [...db.refunds] })),
            findFirst: vi.fn(async ({ where }: { where: Row }) => ("reopenedFrom" in where ? db.reopened : db.liveAtTable)),
            updateMany: vi.fn(async ({ where }: { where: { status: string } }) => ({ count: db.order?.status === where.status ? 1 : 0 })),
            update: vi.fn(async ({ data }: { data: Row }) => (db.updates.push(data), data)),
            create: vi.fn(async ({ data }: { data: Row }) => (db.created.push(data), data))
        },
        hospitalityOrderLine: { createMany: vi.fn(async ({ data }: { data: Row[] }) => (db.lines.push(...data), { count: data.length })) },
        hospitalityRefund: {
            findUnique: vi.fn(async ({ where }: { where: { id: string } }) => db.refunds.find((r) => r.id === where.id) ?? null),
            create: vi.fn(async ({ data }: { data: Row }) => (db.refunds.push(data), data)),
            createMany: vi.fn(async ({ data }: { data: Row[] }) => (db.refunds.push(...data), { count: data.length }))
        },
        hospitalityShift: { updateMany: vi.fn(async () => ({ count: 1 })), findFirst: vi.fn(async () => db.shift) },
        hospitalityTable: { updateMany: vi.fn(async () => ({ count: 1 })) },
        hospitalityVenue: { findUnique: vi.fn(async () => ({ freeAfterPaying: false })) },
        hospitalityAuditEvent: { count: vi.fn(async () => 0) },
        hospitalityStaff: { findMany: vi.fn(async () => []) }
    };
    return {
        Prisma: { DbNull: "DbNull", PrismaClientKnownRequestError: class extends Error {} },
        prisma: { ...client, $transaction: vi.fn(async (run: (t: unknown) => Promise<unknown>) => run(client)) }
    };
});
vi.mock("@polaris/app-host", () => ({
    host: { session: { requireUser: vi.fn(async () => ({ id: "u" })), sessionCan: vi.fn(async () => db.canManage) } }
}));
vi.mock("@polaris/core/link-password", () => ({ verifyLinkPassword: vi.fn(async () => false) }));
vi.mock("@polaris-app/hospitality/src/lib/live", () => ({ publishHospitalityChange: vi.fn() }));
vi.mock("@polaris-app/hospitality/src/lib/i18n", () => ({ hospitalityT: async () => (key: string) => key }));
vi.mock("@polaris-app/hospitality/src/lib/manager-alerts", () => ({ tellManagers: db.tellManagers }));
vi.mock("@polaris-app/hospitality/src/lib/printing", () => ({ printRefundQuietly: db.printRefund }));
vi.mock("@polaris-app/hospitality/src/lib/invoices", () => ({ rectifyRefund: db.rectify }));
vi.mock("@polaris-app/hospitality/src/lib/stock", () => ({ takeStock: db.takeStock }));
vi.mock("@polaris-app/hospitality/src/lib/audit", async (load) => ({ ...(await load<object>()), audit: db.audit, touchOrder: vi.fn(async () => undefined) }));

const refunds = await import("@polaris-app/hospitality/src/lib/refunds");
const { approver } = await import("@polaris-app/hospitality/src/lib/approval");
const { refundInput, reopenInput, walkOutInput } = await import("@polaris-app/hospitality/src/model/till-schemas");
const { refundable, refundProblem } = await import("@polaris-app/hospitality/src/model/refunds");
const { expectedCash, shiftReport } = await import("@polaris-app/hospitality/src/model/cash");

const manager = { id: "u", name: "Marta" };
const line = (id: string, unitPrice: number, status = "served") => ({
    id, productId: null, name: `Item ${id.slice(-2)}`, unitPrice, taxRateBp: 1000, quantity: 1, modifiers: [], note: "", course: 0, station: "kitchen", discount: null, status, byName: "Ana", sentAt: new Date(), readyAt: null
});

function paidOrder(patch: Row = {}) {
    return {
        id: ORDER, venueId: "v", status: "paid", ticketNo: "T2029-000001", tableId: "t1", areaId: null, label: "", covers: 2, waiterId: null, waiterName: "Ana", staffId: null,
        discount: null, note: "", taxIncluded: true, total: 3000,
        lines: [line(L1, 1000), line(L2, 2000)],
        payments: [{ method: "cash", amount: 1000, rounding: 0, accountId: null }, { method: "card", amount: 2000, rounding: 0, accountId: null }],
        ...patch
    };
}

describe("hospitality refunds - rules", () => {
    const payments = [{ method: "cash", amount: 1000 }, { method: "card", amount: 2000 }];
    it("gives back per method what was paid less what was given back", () => {
        expect(refundable(payments, [{ method: "card", amount: 500 }])).toEqual([
            { method: "cash", accountId: null, amount: 1000, tip: 0 },
            { method: "card", accountId: null, amount: 1500, tip: 0 }
        ]);
        expect(refundable(payments, [{ method: "cash", amount: 1000 }]).map((r) => r.method)).toEqual(["card"]);
    });
    it("refuses more than is left that way, a line twice, and a line not on the check", () => {
        const lines = [{ id: L1, total: 1000 }, { id: L2, total: 2000 }];
        const base = { accountId: null, lines, payments, refunds: [] as { method: string; amount: number; lineIds?: string[] }[] };
        expect(refundProblem({ ...base, method: "cash", amount: 1001, lineIds: [] })).toBe("refund.tooMuch");
        expect(refundProblem({ ...base, method: "other", amount: 1, lineIds: [] })).toBe("refund.tooMuch");
        expect(refundProblem({ ...base, method: "card", amount: 2000, lineIds: [L1] })).toBe("refund.tooMuch");
        expect(refundProblem({ ...base, method: "card", amount: 1000, lineIds: ["0196f1d2-0000-7000-8000-0000000000ff"] })).toBe("refund.lineGone");
        expect(refundProblem({ ...base, refunds: [{ method: "card", amount: 1000, lineIds: [L1] }], method: "card", amount: 1000, lineIds: [L1] })).toBe("refund.lineTwice");
        expect(refundProblem({ ...base, method: "card", amount: 1000, lineIds: [L1] })).toBeNull();
    });
    it("needs a reason, and a tab exactly when it comes off one", () => {
        expect(refundInput.safeParse({ id: R1, orderId: ORDER, method: "cash", amount: 100, reason: " " }).success).toBe(false);
        expect(refundInput.safeParse({ id: R1, orderId: ORDER, method: "account", amount: 100, reason: "Cold" }).success).toBe(false);
        expect(refundInput.safeParse({ id: R1, orderId: ORDER, method: "cash", amount: 100, reason: "Cold" }).success).toBe(true);
        expect(reopenInput.safeParse({ orderId: ORDER, newOrderId: NEW, reason: "" }).success).toBe(false);
        expect(walkOutInput.safeParse({ orderId: ORDER, reason: "Left", pin: "12" }).success).toBe(false);
    });
});

describe("hospitality refunds - the shift report", () => {
    it("takes cash refunds out of the drawer and shows net sales and walk-outs", () => {
        expect(expectedCash(10_000, [{ method: "cash", amount: 3000, tip: 0 }], [], [], [{ method: "cash", amount: 500 }, { method: "card", amount: 700 }])).toBe(12_500);
        const report = shiftReport({
            float: 0,
            payments: [{ method: "cash", amount: 3000, tip: 0 }, { method: "card", amount: 400, tip: 0 }],
            moves: [],
            refunds: [{ method: "cash", amount: 500 }, { method: "cash", amount: 100 }],
            orders: [
                { status: "paid", total: 3000, covers: 2, discounts: 0, lines: [] },
                { status: "walkout", total: 1000, paid: 400, covers: 1, discounts: 0, lines: [] }
            ]
        });
        expect(report.refunds).toEqual([{ method: "cash", amount: 600, count: 2 }]);
        expect(report.sales).toBe(3000);
        expect(report.net).toBe(2400);
        expect(report.walkouts).toEqual({ count: 1, lost: 600 });
        expect(report.expected).toBe(2400);
    });
});

describe("hospitality refunds - giving back", () => {
    beforeEach(() => {
        db.order = paidOrder();
        db.shift = { id: "0196f1d2-0000-7000-8000-0000000000s1" };
        db.refunds = [];
        db.created = [];
        db.lines = [];
        db.updates = [];
        db.reopened = null;
        db.liveAtTable = null;
        db.canManage = true;
        db.audit.mockClear();
        db.tellManagers.mockClear();
        db.printRefund.mockClear();
        db.rectify.mockClear();
        db.takeStock.mockClear();
    });

    it("gives back part of the cash, once however often it is sent", async () => {
        const input = refundInput.parse({ id: R1, orderId: ORDER, method: "cash", amount: 400, reason: "Cold soup" });
        await expect(refunds.refund(input, manager, approver(manager, undefined))).resolves.toEqual({ left: 2600, printed: "printed" });
        // The retry prints no second slip.
        await expect(refunds.refund(input, manager, approver(manager, undefined))).resolves.toEqual({ left: 2600, printed: null });
        expect(db.printRefund).toHaveBeenCalledTimes(1);
        expect(db.printRefund).toHaveBeenCalledWith(R1, manager);
        // A confirmed refund rings nobody.
        expect(db.tellManagers).not.toHaveBeenCalled();
        expect(db.refunds).toHaveLength(1);
        expect(db.refunds[0]).toMatchObject({ kind: "refund", method: "cash", amount: 400, shiftId: db.shift!.id, approvedByName: "Marta", reason: "Cold soup" });
        expect(db.audit).toHaveBeenCalledWith(expect.anything(), manager, expect.objectContaining({ kind: "order.refund" }));
    });

    it("asks, in the refund's own transaction, for the rectifying invoice of what went back, without the tip", async () => {
        db.rectify.mockClear();
        const input = refundInput.parse({ id: R1, orderId: ORDER, method: "card", amount: 1000, lineIds: [L1], reason: "Cold soup" });
        await refunds.refund(input, manager, approver(manager, undefined));
        expect(db.rectify).toHaveBeenCalledTimes(1);
        expect(db.rectify).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ orderId: ORDER, refundId: R1, given: 1000, lineIds: [L1] }), manager);
        db.rectify.mockClear();
        db.order = paidOrder();
        await refunds.reopenOrder(reopenInput.parse({ orderId: ORDER, newOrderId: NEW, reason: "Wrong table" }), manager, approver(manager, undefined));
        expect(db.rectify).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ orderId: ORDER, given: 2000, lineIds: [] }), manager);
    });

    it("refuses without a manager, without an open shift, and on a check not paid", async () => {
        const input = refundInput.parse({ id: R1, orderId: ORDER, method: "cash", amount: 400, reason: "Cold" });
        db.canManage = false;
        await expect(refunds.refund(input, manager, approver(manager, undefined))).rejects.toMatchObject({ key: "approval.needed" });
        db.canManage = true;
        db.shift = null;
        await expect(refunds.refund(input, manager, approver(manager, undefined))).rejects.toMatchObject({ key: "till.noShift" });
        db.order = paidOrder({ status: "open" });
        await expect(refunds.refund(input, manager, approver(manager, undefined))).rejects.toMatchObject({ key: "refund.notPaid" });
        expect(db.refunds).toHaveLength(0);
    });

    it("keeps an offline refund whose PIN does not check out, marked unconfirmed and flagged", async () => {
        db.canManage = false;
        const offline = refundInput.parse({ id: R1, orderId: ORDER, method: "cash", amount: 400, reason: "Cold", offlineAt: Date.now() - 60_000 });
        await expect(refunds.refund(offline, manager, approver(manager, undefined))).resolves.toEqual({ left: 2600, printed: "printed" });
        expect(db.refunds[0]).toMatchObject({ confirmation: "unconfirmed", approvedByName: "", offlineAt: expect.any(Date) });
        expect(db.audit).toHaveBeenCalledWith(expect.anything(), manager, expect.objectContaining({ kind: "approval.unconfirmed" }));
        expect(db.tellManagers).toHaveBeenCalledWith(expect.objectContaining({ step: "refund", outcome: "unconfirmed", amount: 400, stepId: R1 }));
        // Online, the same missing say-so refuses as always.
        db.refunds = [];
        const online = refundInput.parse({ id: R1, orderId: ORDER, method: "cash", amount: 400, reason: "Cold" });
        await expect(refunds.refund(online, manager, approver(manager, undefined))).rejects.toMatchObject({ key: "approval.needed" });
        expect(db.refunds).toHaveLength(0);
    });

    it("records an offline refund the server refuses outright, and still refuses it", async () => {
        const offline = refundInput.parse({ id: R1, orderId: ORDER, method: "card", amount: 2001, reason: "Wrong", offlineAt: Date.now() });
        await expect(refunds.refund(offline, manager, approver(manager, undefined))).rejects.toMatchObject({ key: "refund.tooMuch" });
        expect(db.audit).toHaveBeenCalledWith(expect.anything(), manager, expect.objectContaining({ kind: "offline.refused", payload: expect.objectContaining({ step: "refund", refusal: "refund.tooMuch" }) }));
        expect(db.audit.mock.calls.some((c) => JSON.stringify(c).includes("pin"))).toBe(false);
        expect(db.tellManagers).toHaveBeenCalledWith(expect.objectContaining({ step: "refund", outcome: "refused", refusal: "refund.tooMuch", amount: 2001 }));
    });

    it("reopens offline without a confirmed manager, giving the money back unconfirmed", async () => {
        db.canManage = false;
        const input = reopenInput.parse({ orderId: ORDER, newOrderId: NEW, reason: "Wrong table", offlineAt: Date.now() });
        await expect(refunds.reopenOrder(input, manager, approver(manager, undefined))).resolves.toEqual({ orderId: NEW });
        expect(db.refunds.every((r) => r.confirmation === "unconfirmed")).toBe(true);
        expect(db.refunds).toHaveLength(2);
        expect(db.tellManagers).toHaveBeenCalledWith(expect.objectContaining({ step: "reopen", outcome: "unconfirmed", orderId: ORDER }));
    });

    it("lists unconfirmed and refused offline steps on the shift report", () => {
        const report = shiftReport({ float: 0, orders: [], payments: [], moves: [], refunds: [{ method: "cash", amount: 400, confirmation: "unconfirmed" }, { method: "card", amount: 100 }], offlineRefused: 1 });
        expect(report.unconfirmed).toEqual({ count: 1, amount: 400 });
        expect(report.offlineRefused).toBe(1);
        expect(report.refunded).toBe(500);
    });

    it("refuses a card refund larger than what the card paid", async () => {
        const input = refundInput.parse({ id: R1, orderId: ORDER, method: "card", amount: 2001, reason: "Wrong" });
        await expect(refunds.refund(input, manager, approver(manager, undefined))).rejects.toMatchObject({ key: "refund.tooMuch" });
    });

    it("reopens: gives back everything left per method and copies the lines without firing them again", async () => {
        db.refunds = [{ id: R1, method: "card", amount: 500, lineIds: [], accountId: null }];
        const answer = await refunds.reopenOrder(reopenInput.parse({ orderId: ORDER, newOrderId: NEW, reason: "Add dessert" }), manager, approver(manager, undefined));
        expect(answer).toEqual({ orderId: NEW });
        const back = db.refunds.filter((r) => r.kind === "reopen").map((r) => [r.method, r.amount]);
        expect(back).toEqual([["cash", 1000], ["card", 1500]]);
        // The 500 already given back as an amount is not charged again.
        expect(db.created[0]!.discount).toEqual({ kind: "amount", value: 500, reason: "refund.credit" });
        expect(db.created[0]).toMatchObject({ id: NEW, tableId: "t1", reopenedFrom: ORDER, covers: 2 });
        expect(db.lines.map((l) => [l.orderId, l.status, l.unitPrice])).toEqual([[NEW, "served", 1000], [NEW, "served", 2000]]);
        expect(db.lines.every((l) => l.id !== L1 && l.id !== L2)).toBe(true);
    });

    it("gives money back, never stock: a refund or a reopen takes nothing and puts nothing back, and the copies carry what was taken", async () => {
        const taken = new Date("2029-01-25T12:00:00Z");
        db.order = paidOrder({ lines: [{ ...line(L1, 1000), stockAt: taken }, { ...line(L2, 2000, "pending"), stockAt: null }] });
        await refunds.refund(refundInput.parse({ id: R1, orderId: ORDER, method: "cash", amount: 1000, lineIds: [L1], reason: "Cold soup" }), manager, approver(manager, undefined));
        await refunds.reopenOrder(reopenInput.parse({ orderId: ORDER, newOrderId: NEW, reason: "Add dessert" }), manager, approver(manager, undefined));
        expect(db.takeStock).not.toHaveBeenCalled();
        expect(db.lines.map((l) => l.stockAt)).toEqual([null]);
        db.lines = [];
        db.refunds = [];
        db.reopened = null;
        await refunds.reopenOrder(reopenInput.parse({ orderId: ORDER, newOrderId: NEW, reason: "Add dessert" }), manager, approver(manager, undefined));
        expect(db.lines.map((l) => l.stockAt)).toEqual([taken, null]);
    });

    it("reopens onto the check already open at the table, and only once", async () => {
        db.liveAtTable = { id: LIVE_ORDER };
        await expect(refunds.reopenOrder(reopenInput.parse({ orderId: ORDER, newOrderId: NEW, reason: "More" }), manager, approver(manager, undefined))).resolves.toEqual({ orderId: LIVE_ORDER });
        expect(db.created).toHaveLength(0);
        expect(db.lines.every((l) => l.orderId === LIVE_ORDER)).toBe(true);
        db.reopened = { id: LIVE_ORDER };
        const before = db.refunds.length;
        await expect(refunds.reopenOrder(reopenInput.parse({ orderId: ORDER, newOrderId: NEW, reason: "More" }), manager, approver(manager, undefined))).resolves.toEqual({ orderId: LIVE_ORDER });
        expect(db.refunds).toHaveLength(before);
    });

    it("writes off a walk-out: what was not paid is the loss, the table is left to clean", async () => {
        db.order = paidOrder({ status: "open", payments: [{ amount: 1000, rounding: 0 }] });
        const answer = await refunds.walkOut(walkOutInput.parse({ orderId: ORDER, reason: "Left" }), manager, approver(manager, undefined));
        expect(answer).toEqual({ lost: 2000 });
        expect(db.updates[0]).toMatchObject({ status: "walkout", total: 3000, shiftId: db.shift!.id });
        expect(db.audit).toHaveBeenCalledWith(expect.anything(), manager, expect.objectContaining({ kind: "order.walkout" }));
        // Eaten all the same: what was never sent takes its stock now.
        expect(db.takeStock).toHaveBeenCalledWith("v", { orderId: ORDER }, manager);
    });

    it("refuses a walk-out on an empty check (close it instead) and on a paid one", async () => {
        db.order = paidOrder({ status: "open", lines: [], payments: [] });
        await expect(refunds.walkOut(walkOutInput.parse({ orderId: ORDER, reason: "Left" }), manager, approver(manager, undefined))).rejects.toMatchObject({ key: "walkout.empty" });
        db.order = paidOrder();
        await expect(refunds.walkOut(walkOutInput.parse({ orderId: ORDER, reason: "Left" }), manager, approver(manager, undefined))).rejects.toMatchObject({ key: "orders.closed" });
    });
});
