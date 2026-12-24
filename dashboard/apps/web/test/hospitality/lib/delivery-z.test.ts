/**
 * Deliveries in the till's report: the cash each driver collected at the
 * door is named on the X/Z by driver (it is in the drawer's expected cash,
 * and theirs to hand over), card at the door is listed apart, the sales are
 * split by channel, and the delivery fees are summed from the fee lines.
 */

import { describe, expect, it, vi } from "vitest";

const SHIFT = "0196f1d2-0000-7000-8000-0000000000a1";
const LUIS = "0196f1d2-0000-7000-8000-0000000000e1";

const line = (id: string, unitPrice: number, status = "served") => ({ id, name: id, unitPrice, quantity: 1, taxRateBp: 1000, modifiers: [], discount: null, status, promoOff: 0, surcharge: 0 });

vi.mock("@polaris/db", () => ({
    Prisma: { DbNull: "DbNull", PrismaClientKnownRequestError: class extends Error {} },
    prisma: {
        hospitalityShift: { findFirst: vi.fn(async () => ({ id: SHIFT, venueId: "v", float: 10_000, openedAt: new Date("2026-11-30T09:00:00Z"), openedByName: "Ana" })) },
        hospitalityOrder: {
            findMany: vi.fn(async () => [
                { id: "o1", status: "paid", total: 1750, covers: 0, tableId: null, channel: "delivery", discount: null, taxIncluded: true, serviceBp: 0, lines: [line("pizza", 1500), line("fee", 250)], payments: [{ amount: 1750, rounding: 0 }] },
                { id: "o2", status: "paid", total: 2000, covers: 2, tableId: "t", channel: "", discount: null, taxIncluded: true, serviceBp: 0, lines: [line("menu", 2000)], payments: [{ amount: 2000, rounding: 0 }] },
                { id: "o3", status: "paid", total: 2250, covers: 0, tableId: null, channel: "delivery", discount: null, taxIncluded: true, serviceBp: 0, lines: [line("pasta", 2000), line("fee3", 250)], payments: [{ amount: 2250, rounding: 0 }] }
            ])
        },
        hospitalityPayment: {
            findMany: vi.fn(async () => [
                { method: "cash", amount: 1750, tip: 0, rounding: 0, tendered: 5000, byName: "Ana", driverId: LUIS, order: { waiterName: "Ana" } },
                { method: "card", amount: 2000, tip: 0, rounding: 0, tendered: 0, byName: "Ana", driverId: null, order: { waiterName: "Ana" } },
                { method: "card", amount: 2250, tip: 0, rounding: 0, tendered: 0, byName: "Ana", driverId: LUIS, order: { waiterName: "Ana" } }
            ])
        },
        hospitalityStaff: { findMany: vi.fn(async () => [{ id: LUIS, name: "Luis" }]) },
        hospitalityDelivery: { findMany: vi.fn(async () => [{ orderId: "o1", feeLineId: "fee" }, { orderId: "o3", feeLineId: "fee3" }]) },
        hospitalityCashMove: { findMany: vi.fn(async () => []) },
        hospitalityAccountSettlement: { findMany: vi.fn(async () => []) },
        hospitalityGiftCardMove: { groupBy: vi.fn(async () => []) },
        hospitalityRefund: { findMany: vi.fn(async () => []) },
        hospitalityVenue: { findUnique: vi.fn(async () => ({ tenders: null })) },
        hospitalityAuditEvent: { count: vi.fn(async () => 0) }
    }
}));
vi.mock("@polaris/app-host", () => ({ host: {} }));
vi.mock("@polaris-app/hospitality/src/lib/live", () => ({ publishHospitalityChange: vi.fn() }));

const till = await import("@polaris-app/hospitality/src/lib/till");

describe("deliveries on the X and Z", () => {
    it("names the cash each driver owes the drawer, split by channel, with the fees summed", async () => {
        const x = await till.xReport("v");
        const report = x!.report;
        expect(report.drivers).toEqual([{ name: "Luis", deliveries: 2, cash: 1750, card: 2250 }]);
        // The driver's cash is in what the drawer should hold; the card at the door is not.
        expect(report.expected).toBe(10_000 + 1750);
        expect(report.channels).toEqual([
            { channel: "dineIn", orders: 1, sales: 2000 },
            { channel: "delivery", orders: 2, sales: 4000 }
        ]);
        expect(report.deliveryFees).toBe(500);
    });
});
