/**
 * A Spanish venue without its legal name and a valid NIF closes no sale; once
 * they are there, or outside Spain, it charges as before.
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

const cash = { orderId: ORDER, payments: [{ id: PAY, method: "cash", amount: 1500, tip: 0, tendered: 0, lineIds: [] as string[], accountId: null }] };
const venue = (extra: Record<string, unknown>) => {
    db.venue = { ticketPrefix: "T", cashRoundingCents: 0, tenders: [], ...extra } as typeof db.venue;
};

describe("charging on a venue's legal data", () => {
    beforeEach(() => {
        db.created.length = 0;
        db.closed.mockClear();
        check(true, [{ unitPrice: 1500, taxRateBp: 1000 }]);
    });

    it("refuses, storing nothing, without a legal name or with a wrong NIF", async () => {
        for (const extra of [
            { country: "ES", businessName: "", taxId: "B12345674" },
            { country: "ES-CN", businessName: "Bar Ejemplo SL", taxId: "" },
            { country: "ES", businessName: "Bar Ejemplo SL", taxId: "B12345670" }
        ]) {
            venue(extra);
            await expect(till.pay(cash, manager)).rejects.toMatchObject({ message: "till.businessData" });
        }
        expect(db.created).toEqual([]);
        expect(db.closed).not.toHaveBeenCalled();
    });

    it("charges once they are filled in", async () => {
        venue({ country: "ES", businessName: "Bar Ejemplo SL", taxId: "B-12345674" });
        await expect(till.pay(cash, manager)).resolves.toMatchObject({ closed: true });
    });

    it("leaves a venue outside Spain alone", async () => {
        venue({ country: "FR", businessName: "", taxId: "" });
        await expect(till.pay(cash, manager)).resolves.toMatchObject({ closed: true });
    });
});
