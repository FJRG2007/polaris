/**
 * A merged or reopened check charges what was agreed: no discount, voucher,
 * reward, customer, delivery or credit already given back is dropped on the way.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const db = vi.hoisted(() => ({
    current: null as null | ReturnType<typeof import("../helpers/service-db").serviceDb>
}));

vi.mock("@polaris/db", async () => {
    const { serviceDb } = await import("../helpers/service-db");
    db.current = serviceDb();
    return {
        Prisma: { DbNull: null, AnyNull: null, PrismaClientKnownRequestError: class extends Error {} },
        prisma: db.current.prisma
    };
});
vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => undefined }) }));
vi.mock("@polaris/app-host", () => ({ host: { session: { requirePermission: vi.fn(async () => ({ id: "u", name: "Ana" })) } } }));
vi.mock("@polaris-app/hospitality/src/lib/i18n", () => ({ hospitalityT: async () => (key: string) => key }));
vi.mock("@polaris-app/hospitality/src/lib/live", () => ({ publishHospitalityChange: vi.fn() }));
vi.mock("@polaris-app/hospitality/src/lib/stock", () => ({ takeStock: vi.fn(async () => undefined) }));
vi.mock("@polaris-app/hospitality/src/lib/invoices", () => ({ rectifyRefund: vi.fn(async () => null) }));
vi.mock("@polaris-app/hospitality/src/lib/loyalty", () => ({ settleLoyalty: vi.fn(), undoOnReopen: vi.fn(), reverseOnRefund: vi.fn() }));
vi.mock("@polaris-app/hospitality/src/lib/printing", () => ({ printRefundQuietly: vi.fn(async () => null), quietly: vi.fn(async () => null) }));

const orders = await import("@polaris-app/hospitality/src/lib/orders");
const refunds = await import("@polaris-app/hospitality/src/lib/refunds");
const { orderTotals } = await import("@polaris-app/hospitality/src/model/pricing");

const actor = { id: "u", name: "Ana" };
const approve = async () => ({ id: "m", name: "Marta", via: "account" as const });
const rows = (model: string) => db.current!.rows(model);
const add = (model: string, ...items: Record<string, unknown>[]) => rows(model).push(...items);

const check = (id: string, patch: Record<string, unknown> = {}) => ({
    id, venueId: "v", tableId: "t1", status: "open", version: 1, taxIncluded: true, serviceBp: 0, discount: null, allergies: [], channel: "", total: 0,
    customerId: null, voucherId: null, rewardKind: "", rewardUnits: 0, rewardLineId: null, promoCode: "", promoIds: [], note: "", ...patch
});
const line = (id: string, unitPrice: number, patch: Record<string, unknown> = {}) => ({
    id, orderId: "o1", productId: null, name: id, unitPrice, quantity: 1, taxRateBp: 1000, modifiers: [], discount: null, status: "pending", station: "kitchen",
    setOf: null, remakeOf: null, round: 0, held: false, seat: 0, surcharge: 0, promoOff: 0, promoName: "", note: "", course: 0, setName: "", byName: "Ana", createdAt: new Date(), ...patch
});
const payment = (id: string, amount: number) => ({ id, orderId: "o1", shiftId: "s", method: "card", amount, rounding: 0, tip: 0, lineIds: [], voided: null });
const split = (lineId: string) =>
    orders.splitOrder({ orderId: "o1", tableId: "t2", targetOrderId: "o2", lines: [{ lineId, quantity: 1, newLineId: "n1" }] }, actor);
const orderRow = (id: string) => rows("hospitalityOrder").find((o) => o.id === id)!;
const sums = (orderId: string) => {
    const order = orderRow(orderId);
    return orderTotals(rows("hospitalityOrderLine").filter((l) => l.orderId === orderId) as never, order.discount, order.taxIncluded, order.serviceBp);
};

beforeEach(() => {
    db.current!.reset();
    add("hospitalityShift", { id: "s", venueId: "v", closedAt: null, float: 0 });
    add("hospitalityVenue", { id: "v", ticketPrefix: "T", cashRoundingCents: 0, tenders: [], orgId: null });
    add("hospitalityTable", { id: "t1", room: {} }, { id: "t2", room: {} });
});

describe("hospitality merging two tables keeps what each was given", () => {
    beforeEach(() => {
        add("hospitalityOrder", check("o1"), check("o9", { tableId: "t2" }));
        add("hospitalityOrderLine", line("beer", 1000), line("wine", 2000, { orderId: "o9" }));
    });
    const merge = () => orders.moveOrder("o1", "t2", actor);

    it("keeps the joining check's discount as the same money, not spread over the other table", async () => {
        orderRow("o1").discount = { kind: "percent", value: 1000, reason: "Late" };
        await merge();
        expect(sums("o9").total).toBe(2900);
        expect(orderRow("o9").discount).toEqual({ kind: "amount", value: 100, reason: "Late" });
    });

    it("does not stretch the other table's percentage over what joins it", async () => {
        orderRow("o9").discount = { kind: "percent", value: 1000, reason: "Regular" };
        await merge();
        expect(sums("o9").total).toBe(2800);
    });

    it("adds up two amounts off", async () => {
        orderRow("o1").discount = { kind: "amount", value: 200, reason: "Late" };
        orderRow("o9").discount = { kind: "amount", value: 300, reason: "Cold" };
        await merge();
        expect(sums("o9").total).toBe(2500);
    });

    it("carries the customer, the voucher and its hold, the offer code and the reward", async () => {
        Object.assign(orderRow("o1"), { customerId: "c", voucherId: "vc", promoCode: "HAPPY", rewardKind: "stamps", rewardUnits: 9, rewardLineId: "beer", note: "Birthday" });
        add("hospitalityGiftCardHold", { id: "h", cardId: "vc", orderId: "o1", expiresAt: new Date() });
        await merge();
        expect(orderRow("o9")).toMatchObject({ customerId: "c", voucherId: "vc", promoCode: "HAPPY", rewardKind: "stamps", rewardUnits: 9, rewardLineId: "beer", note: "Birthday" });
        expect(rows("hospitalityGiftCardHold")[0]!.orderId).toBe("o9");
        expect(orderRow("o1")).toMatchObject({ voucherId: null, rewardKind: "", rewardUnits: 0 });
    });

    it.each([
        ["two vouchers", { voucherId: "a" }, { voucherId: "b" }, "orders.mergeVouchers"],
        ["two rewards", { rewardKind: "points", customerId: "c" }, { rewardKind: "stamps", customerId: "c" }, "orders.mergeRewards"],
        ["a reward and another customer", { rewardKind: "stamps", customerId: "c" }, { customerId: "d" }, "orders.mergeRewards"],
        ["a points reward and a discount", { rewardKind: "points", customerId: "c", discount: { kind: "amount", value: 1, reason: "p" } }, { discount: { kind: "amount", value: 1, reason: "d" } }, "orders.mergeRewards"]
    ])("refuses %s rather than dropping one", async (_, from, to, key) => {
        Object.assign(orderRow("o1"), from);
        Object.assign(orderRow("o9"), to);
        await expect(merge()).rejects.toMatchObject({ message: key });
    });

    it("never gives the reward item away by splitting it to another table", async () => {
        Object.assign(orderRow("o1"), { customerId: "c", rewardKind: "stamps", rewardUnits: 9, rewardLineId: "beer" });
        add("hospitalityOrderLine", line("more", 100));
        await expect(split("beer")).rejects.toMatchObject({ message: "orders.splitReward" });
    });
});

describe("hospitality reopening a paid check", () => {
    const paid = (patch: Record<string, unknown> = {}, amount = 5000) => {
        add("hospitalityOrder", check("o1", { status: "paid", total: amount, ticketNo: "T1", tableId: null, ...patch }));
        add("hospitalityOrderLine", line("a", 3000, { status: "served" }), line("b", 2000, { status: "served" }));
        add("hospitalityPayment", payment("p1", amount));
    };
    const reopen = () => refunds.reopenOrder({ orderId: "o1", newOrderId: "o2", reason: "Wrong", note: "" }, actor, approve);
    const gaveBack = (amount: number, lineIds: string[] = []) =>
        add("hospitalityRefund", { id: "r0", orderId: "o1", kind: "refund", method: "card", accountId: null, amount, tip: 0, lineIds });

    it("never charges again what was already given back as an amount", async () => {
        paid();
        gaveBack(1000);
        await reopen();
        expect(sums("o2").total).toBe(4000);
    });

    it("keeps that credit under a service charge, never charging more than was kept", async () => {
        paid({ serviceBp: 1000 }, 5500);
        gaveBack(1000);
        await reopen();
        expect(sums("o2").total).toBeLessThanOrEqual(4500);
        expect(sums("o2").total).toBeGreaterThan(4497);
    });

    it("charges the items not given back at what they were charged, after a discount on the check", async () => {
        paid({ discount: { kind: "amount", value: 500, reason: "Late" } }, 4500);
        gaveBack(2700, ["a"]);
        await reopen();
        expect(sums("o2").total).toBe(1800);
    });

    it("keeps a delivery a delivery, with its address and fee", async () => {
        paid({ channel: "delivery" });
        add("hospitalityDelivery", { id: "d", orderId: "o1", venueId: "v", name: "Ana", feeLineId: "b", status: "delivered" });
        await reopen();
        expect(orderRow("o2").channel).toBe("delivery");
        const delivery = rows("hospitalityDelivery")[0]!;
        expect(delivery.orderId).toBe("o2");
        expect(rows("hospitalityOrderLine").find((l) => l.id === delivery.feeLineId)).toMatchObject({ orderId: "o2", name: "b" });
    });

    it("puts the voucher back on the check and gives its use back", async () => {
        paid({ voucherId: "vc" });
        add("hospitalityGiftCard", { id: "vc", uses: 1, balance: 0 });
        add("hospitalityGiftCardMove", { id: "m", cardId: "vc", orderId: "o1", kind: "use", reason: "100" });
        await reopen();
        expect(orderRow("o2").voucherId).toBe("vc");
        expect(rows("hospitalityGiftCard")[0]!.uses).toBe(0);
        expect(rows("hospitalityGiftCardMove").at(-1)).toMatchObject({ kind: "unuse", orderId: "o1" });
        expect(rows("hospitalityGiftCardHold")[0]).toMatchObject({ cardId: "vc", orderId: "o2" });
    });

    it("keeps the discount and the customer when the lines join the check open at the table", async () => {
        paid({ tableId: "t1", discount: { kind: "amount", value: 500, reason: "Late" }, customerId: "c" }, 4500);
        add("hospitalityOrder", check("o5", { tableId: "t1" }));
        add("hospitalityOrderLine", line("c", 1000, { orderId: "o5" }));
        await reopen();
        expect(sums("o5").total).toBe(5500);
        expect(orderRow("o5").customerId).toBe("c");
    });
});
