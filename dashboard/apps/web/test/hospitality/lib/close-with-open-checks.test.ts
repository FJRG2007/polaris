/**
 * Closing the till while tables are still eating. The Z closes only the
 * shift: the open checks are not touched, not counted as sales, and are named
 * on the Z with what is left on them, for the next shift to collect. The Z
 * prints on the till printer as its button says, and a printer that is off
 * never undoes the close. Printed again, it is marked as a copy and carries the
 * same open checks it closed with.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const SHIFT = "0196f1d2-0000-7000-8000-0000000000s1";

const db = vi.hoisted(() => ({
    open: [] as { discount: null; taxIncluded: boolean; lines: object[]; payments: { amount: number; rounding: number }[] }[],
    shiftClosed: vi.fn(async () => ({ count: 1 })),
    orderWrites: vi.fn(),
    audit: vi.fn(async () => undefined),
    printShift: vi.fn(async () => "printed" as string),
    closing: null as null | { payload: unknown },
    shift: null as null | Record<string, unknown>
}));

const line = (unitPrice: number, quantity = 1) => ({ id: `l${unitPrice}`, name: "Caña", unitPrice, quantity, taxRateBp: 1000, modifiers: [], discount: null, status: "sent" });

vi.mock("@polaris/db", () => ({
    Prisma: { DbNull: "DbNull", PrismaClientKnownRequestError: class extends Error {} },
    prisma: {
        hospitalityShift: {
            findFirst: vi.fn(async () => ({ id: SHIFT, venueId: "v", float: 10_000, openedAt: new Date("2026-11-29T09:00:00Z"), openedByName: "Ana" })),
            findUnique: vi.fn(async () => db.shift)
        },
        hospitalityOrder: {
            findMany: vi.fn(async ({ where }: { where: { status?: { in: string[] } } }) => (where.status?.in.includes("open") ? db.open : [])),
            update: db.orderWrites,
            updateMany: db.orderWrites
        },
        hospitalityPayment: { count: vi.fn(async () => 0), findMany: vi.fn(async () => []) },
        hospitalityCashMove: { count: vi.fn(async () => 0), findMany: vi.fn(async () => []) },
        hospitalityAccountSettlement: { count: vi.fn(async () => 0), findMany: vi.fn(async () => []) },
        hospitalityGiftCardMove: { groupBy: vi.fn(async () => []) },
        hospitalityRefund: { count: vi.fn(async () => 0), findMany: vi.fn(async () => []) },
        // The venue's own ways to pay, read for the drawer rules: none here.
        hospitalityVenue: { findUnique: vi.fn(async () => ({ tenders: null })) },
        hospitalityAuditEvent: { count: vi.fn(async () => 0), findFirst: vi.fn(async () => db.closing) },
        $transaction: vi.fn(async (run: (tx: unknown) => Promise<unknown>) => run({ hospitalityPayment: { count: vi.fn(async () => 0) }, hospitalityRefund: { count: vi.fn(async () => 0) }, hospitalityCashMove: { count: vi.fn(async () => 0) }, hospitalityAccountSettlement: { count: vi.fn(async () => 0) }, hospitalityShift: { updateMany: db.shiftClosed }, hospitalityOrder: { update: db.orderWrites, updateMany: db.orderWrites } }))
    }
}));
vi.mock("@polaris/app-host", () => ({ host: {} }));
vi.mock("@polaris-app/hospitality/src/lib/live", () => ({ publishHospitalityChange: vi.fn() }));
vi.mock("@polaris-app/hospitality/src/lib/events", () => ({ shiftClosed: vi.fn() }));
vi.mock("@polaris-app/hospitality/src/lib/printing", () => ({
    printShift: db.printShift,
    quietly: async <T,>(_what: string, run: () => Promise<T>) => run().catch(() => null)
}));
vi.mock("@polaris-app/hospitality/src/lib/audit", async (load) => ({ ...(await load<object>()), audit: db.audit, nextNumber: vi.fn(async () => 7) }));

const till = await import("@polaris-app/hospitality/src/lib/till");

const manager = { id: "m", name: "Lola" };

describe("hospitality close the till with tables open", () => {
    beforeEach(() => {
        db.open = [
            // Table 4: 2 x 2,50, nothing paid.
            { discount: null, taxIncluded: true, lines: [line(250, 2)], payments: [] },
            // Table 9: 12,00 with 5,00 paid by one guest before the close.
            { discount: null, taxIncluded: true, lines: [line(1200)], payments: [{ amount: 500, rounding: 0 }] }
        ];
        db.printShift.mockReset();
        db.printShift.mockResolvedValue("printed");
        for (const f of [db.shiftClosed, db.orderWrites, db.audit]) f.mockClear();
    });

    it("closes the shift, leaves the open checks alone and names them on the Z", async () => {
        const closed = await till.closeShift("v", 10_000, manager);
        expect(closed.zNumber).toBe(7);
        expect(closed.carried).toEqual({ count: 2, due: 500 + 700 });
        expect(closed.report.sales).toBe(0);
        expect(db.orderWrites).not.toHaveBeenCalled();
        expect(db.audit).toHaveBeenCalledWith(expect.anything(), manager, expect.objectContaining({ kind: "shift.close", payload: expect.objectContaining({ carried: { count: 2, due: 1200 } }) }));
    });

    it("prints the Z once with the open checks on it", async () => {
        const closed = await till.closeShift("v", 10_000, manager);
        expect(closed.printed).toBe("printed");
        expect(db.printShift).toHaveBeenCalledTimes(1);
        expect(db.printShift).toHaveBeenCalledWith(expect.objectContaining({ shiftId: SHIFT, carried: { count: 2, due: 1200 }, shift: expect.objectContaining({ zNumber: 7, counted: 10_000, closedByName: "Lola" }) }), false);
    });

    it("a printer that is off never undoes the close", async () => {
        db.printShift.mockRejectedValue(new Error("socket closed"));
        const closed = await till.closeShift("v", 9_500, manager);
        expect(closed.printed).toBeNull();
        expect(closed.difference).toBe(-500);
        expect(db.shiftClosed).toHaveBeenCalledTimes(1);
    });

    it("prints again as a copy, with the open checks it closed with", async () => {
        db.shift = { id: SHIFT, venueId: "v", float: 10_000, openedAt: new Date(), closedAt: new Date(), zNumber: 7, openedByName: "Ana", closedByName: "Lola", counted: 10_000, expected: 10_000 };
        db.closing = { payload: { zNumber: 7, carried: { count: 2, due: 1200 } } };
        await till.reprintZ(SHIFT, manager);
        expect(db.printShift).toHaveBeenCalledWith(expect.objectContaining({ carried: { count: 2, due: 1200 } }), true);
    });

    it("a shift still open, or another venue's, has no Z to print again", async () => {
        db.shift = { id: SHIFT, venueId: "v", closedAt: null, zNumber: null };
        await expect(till.reprintZ(SHIFT, manager)).rejects.toMatchObject({ key: "till.noShift" });
        db.shift = { id: SHIFT, venueId: "other", closedAt: new Date(), zNumber: 3 };
        await expect(till.reprintZ(SHIFT, { id: "d", name: "Bar", device: true, venueId: "v" })).rejects.toMatchObject({ key: "till.noShift" });
    });
});
