/**
 * Paying a check with tax on top and with cash rounding: the server works out
 * both itself. The closing cash payment of the rounded rest closes the check
 * with the rounding stored and audited; a rounding is never taken from the
 * device, and a card payment never rounds.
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
            createMany: vi.fn(
                async ({ data }: { data: Array<Record<string, unknown>> }) => (
                    db.created.push(...data),
                    { count: data.length }
                )
            )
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
            hospitalityOrder: {
                findUnique: vi.fn(async () => ({ venueId: "v", status: "open", ticketNo: null }))
            },
            hospitalityShift: { findFirst: vi.fn(async () => ({ id: "s", venueId: "v" })) },
            hospitalityVenue: { findUnique: vi.fn(async () => db.venue) },
            $transaction: vi.fn(async (run: (t: unknown) => Promise<unknown>) => run(tx))
        }
    };
});
vi.mock("@polaris-app/hospitality/src/lib/live", () => ({ publishHospitalityChange: vi.fn() }));
vi.mock("@polaris-app/hospitality/src/lib/audit", async (load) => ({
    ...(await load<object>()),
    audit: db.audit,
    touchOrder: vi.fn(async () => undefined)
}));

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
        lines: lines.map((l, i) => ({
            id: `l${i}`,
            quantity: 1,
            modifiers: [],
            discount: null,
            status: "sent",
            ...l
        }))
    };
}

const payment = (method: "cash" | "card", amount: number) => ({
    orderId: ORDER,
    payments: [
        { id: PAY, method, amount, tip: 0, tendered: 0, lineIds: [] as string[], accountId: null }
    ]
});

describe("hospitality payments with tax and rounding", () => {
    beforeEach(() => {
        db.created.length = 0;
        db.audit.mockClear();
        db.closed.mockClear();
        db.dirty.mockClear();
        db.venue = { ticketPrefix: "T", cashRoundingCents: 5 };
    });

    it("closes a 12.32 check with 12.30 in cash, storing and auditing a 2-cent rounding", async () => {
        check(true, [{ unitPrice: 1232, taxRateBp: 1000 }]);
        const answer = await till.pay(payment("cash", 1230), manager);
        expect(answer).toMatchObject({ closed: true, due: 0 });
        expect(db.created[0]).toMatchObject({ amount: 1230, rounding: 2 });
        expect(db.audit).toHaveBeenCalledWith(
            expect.anything(),
            manager,
            expect.objectContaining({
                kind: "payment.add",
                payload: expect.objectContaining({ amount: 1230, rounding: 2 })
            })
        );
        expect(db.closed).toHaveBeenCalledWith(
            expect.objectContaining({
                data: expect.objectContaining({ status: "paid", total: 1232 })
            })
        );
        // The guests leave: the table now needs cleaning - unless its room is a bar.
        expect(db.dirty).toHaveBeenCalledWith({
            where: {
                id: "0196f1d2-0000-7000-8000-0000000000t1",
                room: { service: { not: "counter" } }
            },
            data: { dirtySince: expect.any(Date) }
        });
    });

    it("a venue that frees a paid table at once leaves it ready for guests", async () => {
        db.venue = {
            ticketPrefix: "T",
            cashRoundingCents: 5,
            freeAfterPaying: true
        } as typeof db.venue;
        check(true, [{ unitPrice: 1232, taxRateBp: 1000 }]);
        const answer = await till.pay(payment("cash", 1230), manager);
        expect(answer.closed).toBe(true);
        // Only a room that says it is a dining room keeps its tables to clean.
        expect(db.dirty).toHaveBeenCalledWith({
            where: { id: "0196f1d2-0000-7000-8000-0000000000t1", room: { service: "table" } },
            data: { dirtySince: expect.any(Date) }
        });
        expect(db.dirty).toHaveBeenCalledTimes(1);
    });

    it("never rounds a card payment, nor a cash amount that is not the rounded rest", async () => {
        check(true, [{ unitPrice: 1232, taxRateBp: 1000 }]);
        await till.pay(payment("card", 1230), manager);
        expect(db.created[0]).toMatchObject({ amount: 1230, rounding: 0 });
        db.created.length = 0;
        const answer = await till.pay(payment("cash", 1000), manager);
        expect(db.created[0]).toMatchObject({ rounding: 0 });
        expect(answer.closed).toBe(false);
        // A check still open leaves the table as it is.
        expect(db.dirty).not.toHaveBeenCalled();
    });

    it("does not round where the venue has no rounding", async () => {
        db.venue = { ticketPrefix: "T", cashRoundingCents: 0 };
        check(true, [{ unitPrice: 1232, taxRateBp: 1000 }]);
        const answer = await till.pay(payment("cash", 1230), manager);
        expect(answer).toMatchObject({ closed: false, due: 2 });
    });

    it("charges the tax on top on a tax-added check, to the cent", async () => {
        db.venue = { ticketPrefix: "T", cashRoundingCents: 0 };
        check(false, [
            { unitPrice: 1099, taxRateBp: 825 },
            { unitPrice: 1099, taxRateBp: 825 }
        ]);
        await expect(till.pay(payment("card", 2198), manager)).resolves.toMatchObject({
            closed: false,
            due: 181
        });
        check(false, [
            { unitPrice: 1099, taxRateBp: 825 },
            { unitPrice: 1099, taxRateBp: 825 }
        ]);
        await expect(till.pay(payment("card", 2380), manager)).rejects.toThrow();
        check(false, [
            { unitPrice: 1099, taxRateBp: 825 },
            { unitPrice: 1099, taxRateBp: 825 }
        ]);
        await expect(till.pay(payment("card", 2379), manager)).resolves.toMatchObject({
            closed: true
        });
        expect(db.closed).toHaveBeenLastCalledWith(
            expect.objectContaining({ data: expect.objectContaining({ total: 2379 }) })
        );
    });
});
