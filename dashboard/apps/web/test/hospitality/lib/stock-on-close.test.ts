/**
 * A check that closes takes the stock of whatever on it was never sent (a
 * drink poured at the bar, a check paid without Send); a part payment that
 * leaves it open takes nothing yet.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const ORDER = "0196f1d2-0000-7000-8000-000000000001";
const PAY = "0196f1d2-0000-7000-8000-000000000003";

const db = vi.hoisted(() => ({
    order: {} as Record<string, unknown>,
    takeStock: vi.fn(async () => undefined)
}));

vi.mock("@polaris/db", () => {
    const tx = {
        hospitalityShift: { updateMany: vi.fn(async () => ({ count: 1 })) },
        hospitalityPayment: { findMany: vi.fn(async () => []), createMany: vi.fn(async ({ data }: { data: unknown[] }) => ({ count: data.length })) },
        hospitalityOrder: { findUniqueOrThrow: vi.fn(async () => db.order), update: vi.fn(async () => ({})) },
        hospitalityCounter: { upsert: vi.fn(async () => ({ value: 7 })) },
        hospitalityTable: { updateMany: vi.fn(async () => ({ count: 1 })) }
    };
    return {
        Prisma: { DbNull: "DbNull", PrismaClientKnownRequestError: class extends Error {} },
        prisma: {
            hospitalityOrder: { findUnique: vi.fn(async () => ({ venueId: "v", status: "open", ticketNo: null })) },
            hospitalityShift: { updateMany: vi.fn(async () => ({ count: 1 })), findFirst: vi.fn(async () => ({ id: "s", venueId: "v" })) },
            hospitalityVenue: { findUnique: vi.fn(async () => ({ ticketPrefix: "T", cashRoundingCents: 0 })) },
            $transaction: vi.fn(async (run: (t: unknown) => Promise<unknown>) => run(tx))
        }
    };
});
vi.mock("@polaris-app/hospitality/src/lib/live", () => ({ publishHospitalityChange: vi.fn() }));
vi.mock("@polaris-app/hospitality/src/lib/events", () => ({ billPaid: vi.fn() }));
vi.mock("@polaris-app/hospitality/src/lib/stock", () => ({ takeStock: db.takeStock }));
vi.mock("@polaris-app/hospitality/src/lib/audit", async (load) => ({ ...(await load<object>()), audit: vi.fn(async () => undefined), touchOrder: vi.fn(async () => undefined) }));

const till = await import("@polaris-app/hospitality/src/lib/till");
const cashier = { id: "u", name: "Ana" };
const payment = (amount: number) => ({ orderId: ORDER, payments: [{ id: PAY, method: "cash", amount, tip: 0, tendered: 0, lineIds: [] as string[], accountId: null }] });

describe("hospitality stock when a check closes", () => {
    beforeEach(() => {
        db.takeStock.mockClear();
        db.order = {
            id: ORDER,
            venueId: "v",
            tableId: null,
            taxIncluded: true,
            discount: null,
            payments: [],
            lines: [{ id: "l1", quantity: 1, modifiers: [], discount: null, status: "pending", unitPrice: 1500, taxRateBp: 1000 }]
        };
    });

    it("takes what was never sent once the check is paid", async () => {
        await expect(till.pay(payment(1500), cashier)).resolves.toMatchObject({ closed: true });
        expect(db.takeStock).toHaveBeenCalledWith("v", { orderId: ORDER }, cashier);
    });

    it("takes nothing while part of it is still to pay", async () => {
        await expect(till.pay(payment(500), cashier)).resolves.toMatchObject({ closed: false });
        expect(db.takeStock).not.toHaveBeenCalled();
    });
});
