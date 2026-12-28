/**
 * Paying with a venue tender: it must be the venue's and still offered, and only
 * cash or a tender that gives change may be handed over for more than it pays.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const ORDER = "0196f1d2-0000-7000-8000-000000000001";
const PAY = "0196f1d2-0000-7000-8000-000000000003";

const db = vi.hoisted(() => ({
    audit: vi.fn(async () => undefined),
    created: [] as Array<Record<string, unknown>>,
    order: {} as Record<string, unknown>,
    venue: { ticketPrefix: "T", cashRoundingCents: 5 },
    closed: vi.fn(async () => ({})),
    dirty: vi.fn(async () => ({ count: 1 }))
}));

vi.mock("@polaris/db", () => {
    const tx = {
        hospitalityPayment: {
            findMany: vi.fn(async () => []),
            createMany: vi.fn(async ({ data }: { data: Array<Record<string, unknown>> }) => (db.created.push(...data), { count: data.length }))
        },
        hospitalityOrder: { findUniqueOrThrow: vi.fn(async () => db.order), update: db.closed },
        hospitalityShift: { updateMany: vi.fn(async () => ({ count: 1 })) },
        hospitalityCounter: { upsert: vi.fn(async () => ({ value: 7 })) },
        hospitalityTable: { updateMany: db.dirty },
        hospitalityShift: { updateMany: vi.fn(async () => ({ count: 1 })) }
    };
    return {
        Prisma: { DbNull: "DbNull", PrismaClientKnownRequestError: class extends Error {} },
        prisma: {
            hospitalityOrder: { findUnique: vi.fn(async () => ({ venueId: "v", status: "open", ticketNo: null })) },
            hospitalityShift: { findFirst: vi.fn(async () => ({ id: "s", venueId: "v" })) },
            hospitalityVenue: { findUnique: vi.fn(async () => db.venue) },
            $transaction: vi.fn(async (run: (t: unknown) => Promise<unknown>) => run(tx))
        }
    };
});
vi.mock("@polaris-app/hospitality/src/lib/live", () => ({ publishHospitalityChange: vi.fn() }));
vi.mock("@polaris-app/hospitality/src/lib/audit", async (load) => ({ ...(await load<object>()), audit: db.audit, touchOrder: vi.fn(async () => undefined) }));

const till = await import("@polaris-app/hospitality/src/lib/till");
const manager = { id: "u", name: "Ana" };

function check(taxIncluded: boolean, lines: Array<{ unitPrice: number; taxRateBp: number }>) {
    db.order = {
        id: ORDER,
        venueId: "v",
        tableId: "0196f1d2-0000-7000-8000-0000000000t1",
        taxIncluded,
        discount: null,
        payments: [],
        lines: lines.map((l, i) => ({ id: `l${i}`, quantity: 1, modifiers: [], discount: null, status: "sent", ...l }))
    };
}

const VOUCHER = "0196f1d2-0000-7000-8000-0000000000a1";
const GIFT = "0196f1d2-0000-7000-8000-0000000000a2";
const OLD = "0196f1d2-0000-7000-8000-0000000000a3";
const TENDERS = [
    { id: VOUCHER, name: "Ticket Restaurant", inDrawer: true, change: true, refundSameWay: false, archived: false },
    { id: GIFT, name: "Gift card", inDrawer: false, change: false, refundSameWay: true, archived: false },
    { id: OLD, name: "Old voucher", inDrawer: false, change: true, refundSameWay: true, archived: true }
];

const payment = (method: string, amount: number, tendered = 0, tip = 0) => ({ orderId: ORDER, payments: [{ id: PAY, method, amount, tip, tendered, lineIds: [] as string[], accountId: null }] });

describe("hospitality payments with venue tenders", () => {
    beforeEach(() => {
        db.created.length = 0;
        db.venue = { ticketPrefix: "T", cashRoundingCents: 0, tenders: TENDERS } as typeof db.venue;
        check(true, [{ unitPrice: 1500, taxRateBp: 1000 }]);
    });

    it("refuses a tender the venue stopped offering, or one it never had", async () => {
        await expect(till.pay(payment(`tender:${OLD}`, 1500), manager)).rejects.toMatchObject({ message: "till.tenderGone" });
        await expect(till.pay(payment("tender:0196f1d2-0000-7000-8000-0000000000ff", 1500), manager)).rejects.toMatchObject({ message: "till.tenderGone" });
        expect(db.created).toEqual([]);
    });

    it("refuses change on a tender that gives none, and on a card", async () => {
        await expect(till.pay(payment(`tender:${GIFT}`, 1500, 2000), manager)).rejects.toMatchObject({ message: "till.noChange" });
        await expect(till.pay(payment("card", 1500, 2000), manager)).rejects.toMatchObject({ message: "till.noChange" });
        expect(db.created).toEqual([]);
    });

    it("takes a voucher worth more than the bill, with its tip, storing what was handed over", async () => {
        const answer = await till.pay(payment(`tender:${VOUCHER}`, 1500, 2000, 150), manager);
        expect(answer).toMatchObject({ closed: true, due: 0 });
        expect(db.created[0]).toMatchObject({ method: `tender:${VOUCHER}`, amount: 1500, tip: 150, tendered: 2000 });
    });

    it("takes a gift card for exactly the bill", async () => {
        await expect(till.pay(payment(`tender:${GIFT}`, 1500), manager)).resolves.toMatchObject({ closed: true });
        expect(db.created[0]).toMatchObject({ method: `tender:${GIFT}`, amount: 1500 });
    });
});
