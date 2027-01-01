/**
 * What must never happen on a check: an item charged twice, money lost in a
 * split, a reopen or a refund, a payment refused after it was taken, an allergy
 * forgotten on the way to another table, or one organization acting on
 * another's venue.
 */

import { serviceDb } from "../helpers/service-db";
import { beforeEach, describe, expect, it, vi } from "vitest";

const db = vi.hoisted(() => ({
    current: null as null | ReturnType<typeof import("../helpers/service-db").serviceDb>,
    orgs: new Set<string>()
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
vi.mock("@polaris/app-host", () => ({
    host: {
        session: { requirePermission: vi.fn(async () => ({ id: "u", name: "Ana" })) },
        workspaceScope: { orgAccess: vi.fn(async (_: unknown, orgId: string) => (db.orgs.has(orgId) ? { permissions: [] } : null)) }
    }
}));
vi.mock("@polaris-app/hospitality/src/lib/i18n", () => ({ hospitalityT: async () => (key: string) => key }));
vi.mock("@polaris-app/hospitality/src/lib/live", () => ({ publishHospitalityChange: vi.fn() }));
vi.mock("@polaris-app/hospitality/src/lib/events", () => ({ billPaid: vi.fn(), shiftClosed: vi.fn(), orderSent: vi.fn() }));
vi.mock("@polaris-app/hospitality/src/lib/stock", () => ({ takeStock: vi.fn(async () => undefined) }));
vi.mock("@polaris-app/hospitality/src/lib/invoices", () => ({ rectifyRefund: vi.fn(async () => null) }));
vi.mock("@polaris-app/hospitality/src/lib/loyalty", () => ({ settleLoyalty: vi.fn(), undoOnReopen: vi.fn(), reverseOnRefund: vi.fn() }));
vi.mock("@polaris-app/hospitality/src/lib/printing", () => ({ printRefundQuietly: vi.fn(async () => null), quietly: vi.fn(async () => null) }));

const orders = await import("@polaris-app/hospitality/src/lib/orders");
const till = await import("@polaris-app/hospitality/src/lib/till");
const refunds = await import("@polaris-app/hospitality/src/lib/refunds");
const { outcome } = await import("@polaris-app/hospitality/src/lib/outcome");
const { splitInput } = await import("@polaris-app/hospitality/src/model/order-schemas");

const actor = { id: "u", name: "Ana" };
const approve = async () => ({ id: "m", name: "Marta", via: "account" as const });
const rows = (model: string) => db.current!.rows(model);
const add = (model: string, ...items: Record<string, unknown>[]) => rows(model).push(...items);

const check = (id: string, patch: Record<string, unknown> = {}) => ({
    id, venueId: "v", tableId: "t1", status: "open", version: 1, taxIncluded: true, serviceBp: 0, discount: null, allergies: [], channel: "", total: 0, ...patch
});
const line = (id: string, unitPrice: number, patch: Record<string, unknown> = {}) => ({
    id, orderId: "o1", productId: null, name: id, unitPrice, quantity: 1, taxRateBp: 1000, modifiers: [], discount: null, status: "pending", station: "kitchen",
    setOf: null, remakeOf: null, round: 0, held: false, seat: 0, surcharge: 0, promoOff: 0, promoName: "", note: "", course: 0, setName: "", byName: "Ana", createdAt: new Date(), ...patch
});
const payment = (id: string, amount: number, patch: Record<string, unknown> = {}) => ({
    id, orderId: "o1", shiftId: "s", method: "card", amount, rounding: 0, tip: 0, lineIds: [], voided: null, ...patch
});
const total = (orderId: string) =>
    rows("hospitalityOrderLine")
        .filter((l) => l.orderId === orderId && l.status !== "void")
        .reduce((sum, l) => sum + l.unitPrice * l.quantity + (l.surcharge ?? 0) - (l.promoOff ?? 0) - (l.discount?.kind === "amount" ? l.discount.value : 0), 0);
const split = (lineId: string, quantity = 1) =>
    orders.splitOrder({ orderId: "o1", tableId: "t2", targetOrderId: "o2", lines: [{ lineId, quantity, newLineId: "n1" }] }, actor);

beforeEach(() => {
    db.current!.reset();
    db.orgs.clear();
    add("hospitalityShift", { id: "s", venueId: "v", closedAt: null, float: 0 });
    add("hospitalityVenue", { id: "v", ticketPrefix: "T", cashRoundingCents: 0, tenders: [], orgId: null });
    add("hospitalityTable", { id: "t1", room: {} }, { id: "t2", room: {} });
});

describe("hospitality splitting a check", () => {
    beforeEach(() => add("hospitalityOrder", check("o1")));

    it("never moves an item that is already paid to another check", async () => {
        add("hospitalityOrderLine", line("beer", 300), line("wine", 900));
        add("hospitalityPayment", payment("p1", 300, { lineIds: ["beer"] }));
        await expect(split("beer")).rejects.toMatchObject({ message: "orders.paidLine" });
    });

    it("never leaves a check totaling less than was paid on it", async () => {
        add("hospitalityOrderLine", line("beer", 300), line("wine", 900));
        add("hospitalityPayment", payment("p1", 1000));
        await expect(split("wine")).rejects.toMatchObject({ message: "orders.belowPaid" });
    });

    it("shares money off in cents between the parts of a line, never copying it", async () => {
        add("hospitalityOrderLine", line("beer", 300, { quantity: 3, promoOff: 90, discount: { kind: "amount", value: 100, reason: "Late" } }));
        // A payment freezes the offers, so what the split writes is what is charged.
        add("hospitalityPayment", payment("p1", 100));
        await split("beer");
        const parts = rows("hospitalityOrderLine");
        expect(parts.reduce((sum, l) => sum + l.discount.value, 0)).toBe(100);
        // The check with the payment keeps its share of the offer; the new one works its own out.
        expect(total("o1")).toBe(600 - 60 - 67);
    });

    it("keeps the allergies and a percentage off on the new check", async () => {
        rows("hospitalityOrder")[0]!.allergies = ["gluten"];
        rows("hospitalityOrder")[0]!.discount = { kind: "percent", value: 1000, reason: "Regular" };
        add("hospitalityOrderLine", line("beer", 300), line("wine", 900));
        await split("beer");
        expect(rows("hospitalityOrder").find((o) => o.id === "o2")).toMatchObject({ allergies: ["gluten"], discount: { kind: "percent", value: 1000 } });
    });

    it("refuses a line named twice, which would copy its items", () => {
        const id = "0196f1d2-0000-7000-8000-000000000001";
        const move = { lineId: id, quantity: 1, newLineId: id };
        expect(splitInput.safeParse({ orderId: id, tableId: id, targetOrderId: id, lines: [move, move] }).success).toBe(false);
    });

    it("carries the allergies when a table is merged into another", async () => {
        rows("hospitalityOrder")[0]!.allergies = ["gluten"];
        add("hospitalityOrder", check("o9", { tableId: "t2" }));
        await orders.moveOrder("o1", "t2", actor);
        expect(rows("hospitalityOrder").find((o) => o.id === "o9")!.allergies).toContain("gluten");
    });
});

describe("hospitality taking items off", () => {
    beforeEach(() => add("hospitalityOrder", check("o1")));

    it("does not delete a line the kitchen was sent a moment ago", async () => {
        add("hospitalityOrderLine", line("beer", 300));
        db.current!.before.hospitalityOrder = () => (rows("hospitalityOrderLine")[0]!.status = "sent");
        await expect(orders.removeLine("beer", actor)).rejects.toMatchObject({ message: "orders.changed" });
        expect(rows("hospitalityOrderLine")).toHaveLength(1);
    });

    it("does not void without approval a round fired a moment ago", async () => {
        add("hospitalityOrderLine", line("beer", 300));
        db.current!.before.hospitalityOrder = () => (rows("hospitalityOrderLine")[0]!.status = "sent");
        await expect(orders.voidOrder({ orderId: "o1", reason: "" }, actor, approve)).rejects.toMatchObject({ message: "orders.changed" });
    });

    it("closes a check whose only payment was voided", async () => {
        add("hospitalityPayment", payment("p1", 300, { voided: { id: "r" } }));
        await orders.voidOrder({ orderId: "o1", reason: "" }, actor, approve);
        expect(rows("hospitalityOrder")[0]!.status).toBe("void");
    });
});

describe("hospitality the same payment sent twice", () => {
    const send = (amount: number) =>
        till.pay({ orderId: "o1", payments: [{ id: "p1", method: "card", amount, tip: 0, tendered: 0, lineIds: [], accountId: null }] }, actor);

    beforeEach(() => {
        add("hospitalityOrder", check("o1"));
        add("hospitalityOrderLine", line("beer", 300), line("wine", 900));
    });

    it("answers a part payment the first send stored while this one waited", async () => {
        db.current!.before.hospitalityOrder = () => add("hospitalityPayment", payment("p1", 500));
        await expect(send(500)).resolves.toMatchObject({ closed: false, due: 700 });
        expect(rows("hospitalityPayment")).toHaveLength(1);
    });

    it("answers the payment that closed the check instead of refusing it", async () => {
        db.current!.before.hospitalityOrder = () => {
            add("hospitalityPayment", payment("p1", 1200));
            Object.assign(rows("hospitalityOrder")[0]!, { status: "paid", ticketNo: "T1" });
        };
        await expect(send(1200)).resolves.toMatchObject({ closed: true, ticketNo: "T1" });
    });

    it("takes no money into a till that was closed a moment ago", async () => {
        db.current!.before.hospitalityOrder = () => (rows("hospitalityShift")[0]!.closedAt = new Date());
        await expect(send(500)).rejects.toMatchObject({ message: "till.noShift" });
        expect(rows("hospitalityPayment")).toHaveLength(0);
    });
});

describe("hospitality at the close and after it", () => {
    it("counts a billed, unpaid check as carried over", async () => {
        add("hospitalityOrder", check("o1", { status: "billed" }));
        add("hospitalityOrderLine", line("beer", 300));
        await expect(till.carriedOver("v")).resolves.toMatchObject({ count: 1 });
    });

    const paid = () => {
        add("hospitalityOrder", check("o1", { status: "paid", total: 1000, ticketNo: "T1", tableId: null }));
        add("hospitalityOrderLine", line("a", 1000, { status: "served" }), line("b", 1000, { status: "served" }));
        add("hospitalityPayment", payment("p1", 1000));
    };

    it("gives back for one item what was charged for it, not its price before the discount", async () => {
        paid();
        const [shown] = await refunds.readPaidChecks("v", "T1");
        expect(shown!.lines.map((l) => l.total)).toEqual([500, 500]);
        await expect(
            refunds.refund({ id: "r1", orderId: "o1", method: "card", accountId: null, amount: 1000, tip: 0, lineIds: ["a"], reason: "Cold", note: "" }, actor, approve)
        ).rejects.toMatchObject({ message: "refund.tooMuch" });
    });

    it("reopens with the surcharge and the offers the check was charged with", async () => {
        paid();
        Object.assign(rows("hospitalityOrderLine")[0]!, { surcharge: 100, promoOff: 50, promoName: "Happy hour" });
        await refunds.reopenOrder({ orderId: "o1", newOrderId: "o2", reason: "Wrong", note: "" }, actor, approve);
        expect(rows("hospitalityOrderLine").find((l) => l.orderId === "o2")).toMatchObject({ surcharge: 100, promoOff: 50, promoName: "Happy hour" });
    });
});

describe("hospitality venues of another organization", () => {
    const open = () => outcome("hospitality.orders.write", async (user) => ({ moved: await orders.moveOrder("o1", "t2", user) }), "service");

    beforeEach(() => {
        rows("hospitalityVenue")[0]!.orgId = "acme";
        add("hospitalityOrder", check("o1"));
    });

    it("answers as if the check did not exist to someone who is not a member", async () => {
        await expect(open()).resolves.toMatchObject({ ok: false, error: "orders.gone" });
    });

    it("lets a member work", async () => {
        db.orgs.add("acme");
        await expect(open()).resolves.toMatchObject({ ok: true });
    });
});

describe("hospitality a check another till already closed", () => {
    const send = (id: string, amount: number) =>
        till.pay({ orderId: "o1", payments: [{ id, method: "card", amount, tip: 0, tendered: 0, lineIds: [], accountId: null }] }, actor);

    beforeEach(() => {
        add("hospitalityOrder", check("o1", { status: "paid", total: 1200, ticketNo: "T1" }));
        add("hospitalityOrderLine", line("beer", 1200));
        add("hospitalityPayment", payment("p1", 1200));
    });

    it("refuses new money instead of answering that it was taken", async () => {
        await expect(send("p2", 1200)).rejects.toMatchObject({ message: "orders.closed" });
        expect(rows("hospitalityPayment")).toHaveLength(1);
    });

    it("answers a stored payment sent again after the till was closed", async () => {
        rows("hospitalityShift")[0]!.closedAt = new Date();
        await expect(send("p1", 1200)).resolves.toMatchObject({ closed: true, ticketNo: "T1" });
    });

    it("answers a check closed with nothing to pay, sent again", async () => {
        rows("hospitalityPayment").splice(0);
        await expect(send("z1", 0)).resolves.toMatchObject({ closed: true });
    });
});

describe("hospitality splitting a dish with an option made elsewhere", () => {
    const fries = (patch: Record<string, unknown> = {}) =>
        line("fries", 0, { setOf: "burger", station: "fryer", setName: "burger", modifiers: [], ...patch });
    const withOption = { modifiers: [{ id: "m1", name: "Fries", price: 0, station: "fryer" }] };
    beforeEach(() => add("hospitalityOrder", check("o1")));
    const on = (orderId: string) => rows("hospitalityOrderLine").filter((l) => l.orderId === orderId);

    it("takes the option's line with the whole dish", async () => {
        add("hospitalityOrderLine", line("burger", 900, withOption), fries(), line("wine", 900));
        await split("burger");
        expect(on("o2").map((l) => l.id).sort()).toEqual(["burger", "fries"]);
        expect(on("o1").map((l) => l.id)).toEqual(["wine"]);
    });

    it("splits the option's line with part of the dish", async () => {
        add("hospitalityOrderLine", line("burger", 900, { ...withOption, quantity: 3 }), fries({ quantity: 6 }));
        await split("burger", 1);
        expect(on("o1").map((l) => l.quantity).sort()).toEqual([2, 4]);
        expect(on("o2").map((l) => l.quantity).sort()).toEqual([1, 2]);
        const moved = on("o2");
        expect(moved.find((l) => l.setOf)!.setOf).toBe(moved.find((l) => !l.setOf)!.id);
    });
});

describe("hospitality splitting a line whose ticket has not printed", () => {
    it("still owes the kitchen the units that moved", async () => {
        add("hospitalityOrder", check("o1"));
        add("hospitalityOrderLine", line("beer", 300, { quantity: 3, status: "sent", sentAt: new Date() }));
        add("hospitalityPrintJob", { id: "j", orderId: "o1", kind: "kitchen", state: "pending", lineIds: ["beer"] });
        await split("beer", 1);
        expect(rows("hospitalityPrintJob").find((j) => j.id === "j")!.lineIds).toEqual(["beer", "n1"]);
    });
});

describe("hospitality voiding a check the kitchen had", () => {
    it("records what the check came to, for the voids log", async () => {
        add("hospitalityOrder", check("o1"));
        add("hospitalityOrderLine", line("beer", 300, { status: "sent" }), line("wine", 900));
        await orders.voidOrder({ orderId: "o1", reason: "Left" }, actor, approve);
        const event = rows("hospitalityAuditEvent").find((e) => e.kind === "order.void")!;
        expect(event.payload).toMatchObject({ total: 1200 });
    });
});
