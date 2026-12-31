/**
 * A happy hour is read at the moment a line was ordered: splitting, reopening,
 * undoing a removal and sending a round taken offline all keep that moment.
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
vi.mock("@polaris-app/hospitality/src/lib/events", () => ({ orderSent: vi.fn() }));
vi.mock("@polaris-app/hospitality/src/lib/stock", () => ({ takeStock: vi.fn(async () => undefined) }));
vi.mock("@polaris-app/hospitality/src/lib/invoices", () => ({ rectifyRefund: vi.fn(async () => null) }));
vi.mock("@polaris-app/hospitality/src/lib/loyalty", () => ({ settleLoyalty: vi.fn(), undoOnReopen: vi.fn(), reverseOnRefund: vi.fn() }));
vi.mock("@polaris-app/hospitality/src/lib/printing", () => ({ printRefundQuietly: vi.fn(async () => null), quietly: vi.fn(async () => null) }));

const orders = await import("@polaris-app/hospitality/src/lib/orders");
const refunds = await import("@polaris-app/hospitality/src/lib/refunds");

const actor = { id: "u", name: "Ana" };
const approve = async () => ({ id: "m", name: "Marta", via: "account" as const });
const rows = (model: string) => db.current!.rows(model);
const add = (model: string, ...items: Record<string, unknown>[]) => rows(model).push(...items);
const taken = new Date("2026-03-02T18:30:00Z");

const check = (id: string, patch: Record<string, unknown> = {}) => ({
    id, venueId: "v", tableId: "t1", status: "open", version: 1, taxIncluded: true, serviceBp: 0, discount: null, allergies: [], channel: "", total: 0,
    customerId: null, voucherId: null, rewardKind: "", rewardUnits: 0, rewardLineId: null, promoCode: "", promoIds: [], note: "", ...patch
});
const line = (id: string, patch: Record<string, unknown> = {}) => ({
    id, orderId: "o1", productId: null, name: id, unitPrice: 300, quantity: 2, taxRateBp: 1000, modifiers: [], discount: null, status: "pending", station: "kitchen",
    setOf: null, remakeOf: null, round: 0, held: false, seat: 0, surcharge: 0, promoOff: 0, promoName: "", note: "", course: 0, setName: "", byName: "Ana", createdAt: taken, ...patch
});
const lineRow = (id: string) => rows("hospitalityOrderLine").find((l) => l.id === id)!;
const beer = {
    id: "p", name: "Beer", price: 300, available: true, taxClass: null, taxRateBp: 1000, modifiers: [], station: null, areaId: null,
    schedule: null, setMenu: null, openPrice: false, category: { station: "bar" }
};
const round = (offlineAt: number) =>
    orders.addLines({ orderId: "o1", offlineAt, lines: [{ id: "l1", productId: "p", quantity: 1, course: 0, seat: 0, modifierIds: [], note: "" }] } as never, actor);

beforeEach(() => {
    db.current!.reset();
    add("hospitalityShift", { id: "s", venueId: "v", closedAt: null, float: 0 });
    add("hospitalityVenue", { id: "v", ticketPrefix: "T", cashRoundingCents: 0, tenders: [], orgId: null, taxRates: {}, timeZone: "UTC" });
    add("hospitalityTable", { id: "t1", room: {} }, { id: "t2", room: {} });
});

describe("the moment a line was ordered", () => {
    it("goes with the units split to another table", async () => {
        add("hospitalityOrder", check("o1"));
        add("hospitalityOrderLine", line("beer"));
        await orders.splitOrder({ orderId: "o1", tableId: "t2", targetOrderId: "o2", lines: [{ lineId: "beer", quantity: 1, newLineId: "n1" }] }, actor);
        expect(lineRow("n1").createdAt).toEqual(taken);
    });

    it("is kept on the lines of a reopened check", async () => {
        add("hospitalityOrder", check("o1", { status: "paid", total: 600, ticketNo: "T1", tableId: null }));
        add("hospitalityOrderLine", line("beer", { status: "served" }));
        add("hospitalityPayment", { id: "p1", orderId: "o1", shiftId: "s", method: "card", amount: 600, rounding: 0, tip: 0, lineIds: [], voided: null });
        await refunds.reopenOrder({ orderId: "o1", newOrderId: "o2", reason: "Wrong", note: "" }, actor, approve);
        expect(rows("hospitalityOrderLine").find((l) => l.orderId === "o2")!.createdAt).toEqual(taken);
    });

    it("comes back with a removal that is undone, with the offer it had", async () => {
        add("hospitalityOrder", check("o1"));
        add("hospitalityPayment", { id: "p1", orderId: "o1", method: "card", amount: 100, rounding: 0, tip: 0, lineIds: [], voided: null });
        const was = { ...line("beer", { promoOff: 300, promoName: "2x1", held: true }), createdAt: taken.toISOString() };
        add("hospitalityAuditEvent", { id: "e", subjectId: "beer", kind: "line.remove", at: new Date(), payload: { line: was } });
        await orders.restoreLine("beer", actor);
        expect(lineRow("beer")).toMatchObject({ promoOff: 300, promoName: "2x1", held: true, createdAt: taken });
    });

    it("is when a round was taken, for one that waited offline", async () => {
        add("hospitalityOrder", check("o1"));
        add("hospitalityProduct", beer);
        const offlineAt = Date.now() - 30 * 60_000;
        await round(offlineAt);
        expect(lineRow("l1").createdAt).toEqual(new Date(offlineAt));
    });

    it("is never in the future, whatever the device's clock says", async () => {
        add("hospitalityOrder", check("o1"));
        add("hospitalityProduct", beer);
        await round(Date.now() + 3_600_000);
        expect((lineRow("l1").createdAt as Date).getTime()).toBeLessThanOrEqual(Date.now());
    });
});
