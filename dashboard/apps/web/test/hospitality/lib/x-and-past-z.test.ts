/**
 * The X on paper and the past Z reports. An X prints the open shift so far
 * with the checks still open and closes nothing; with no shift open it is
 * refused. The past Zs read newest first, a page at a time from the last Z
 * number shown, and never more than a page.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const SHIFT = "0196f1d2-0000-7000-8000-0000000000c1";

const db = vi.hoisted(() => ({
    openShift: null as null | Record<string, unknown>,
    open: [] as object[],
    closed: [] as Record<string, unknown>[],
    findMany: vi.fn(),
    printX: vi.fn(async () => "printed" as string),
    writes: vi.fn()
}));

vi.mock("@polaris/db", () => ({
    Prisma: { DbNull: "DbNull", PrismaClientKnownRequestError: class extends Error {} },
    prisma: {
        hospitalityShift: {
            findFirst: vi.fn(async () => db.openShift),
            findMany: db.findMany,
            updateMany: db.writes
        },
        hospitalityOrder: {
            findMany: vi.fn(async ({ where }: { where: { status?: { in: string[] } } }) => (where.status?.in.includes("open") ? db.open : [])),
            update: db.writes,
            updateMany: db.writes
        },
        hospitalityPayment: { findMany: vi.fn(async () => []) },
        hospitalityCashMove: { findMany: vi.fn(async () => []) },
        hospitalityAccountSettlement: { findMany: vi.fn(async () => []) },
        hospitalityGiftCardMove: { groupBy: vi.fn(async () => []) },
        hospitalityRefund: { findMany: vi.fn(async () => []) },
        hospitalityVenue: { findUnique: vi.fn(async () => ({ tenders: null })) },
        hospitalityAuditEvent: { count: vi.fn(async () => 0), findFirst: vi.fn(async () => null) },
        $transaction: db.writes
    }
}));
vi.mock("@polaris/app-host", () => ({ host: {} }));
vi.mock("@polaris-app/hospitality/src/lib/live", () => ({ publishHospitalityChange: vi.fn() }));
vi.mock("@polaris-app/hospitality/src/lib/events", () => ({ shiftClosed: vi.fn() }));
vi.mock("@polaris-app/hospitality/src/lib/printing", () => ({
    printShift: vi.fn(),
    printX: db.printX,
    quietly: async <T,>(_what: string, run: () => Promise<T>) => run().catch(() => null)
}));

const till = await import("@polaris-app/hospitality/src/lib/till");

const line = (unitPrice: number, quantity = 1) => ({ id: `l${unitPrice}`, name: "Caña", unitPrice, quantity, taxRateBp: 1000, modifiers: [], discount: null, status: "sent" });
const closedRow = (n: number) => ({ id: `s${n}`, zNumber: n, openedAt: new Date("2026-11-29T09:00:00Z"), closedAt: new Date("2026-11-29T23:00:00Z"), closedByName: "Lola", counted: 10_000, expected: 10_050 });

describe("hospitality X report on paper", () => {
    beforeEach(() => {
        db.openShift = { id: SHIFT, venueId: "v", float: 10_000, openedAt: new Date("2026-11-29T09:00:00Z"), openedByName: "Ana" };
        db.open = [{ discount: null, taxIncluded: true, lines: [line(250, 2)], payments: [] }];
        db.printX.mockClear();
        db.writes.mockClear();
    });

    it("prints the open shift with the checks still open and writes nothing", async () => {
        expect(await till.printXReport("v")).toBe("printed");
        expect(db.printX).toHaveBeenCalledOnce();
        const sent = (db.printX.mock.calls[0] as unknown as [{ venueId: string; shiftId: string; open: { count: number; due: number }; shift: { openedByName: string } }])[0];
        expect(sent).toMatchObject({ venueId: "v", shiftId: SHIFT, open: { count: 1, due: 500 }, shift: { openedByName: "Ana" } });
        expect(db.writes).not.toHaveBeenCalled();
    });

    it("is refused with no shift open", async () => {
        db.openShift = null;
        await expect(till.printXReport("v")).rejects.toMatchObject({ key: "till.noShift" });
        expect(db.printX).not.toHaveBeenCalled();
    });
});

describe("hospitality past Z reports", () => {
    beforeEach(() => db.findMany.mockReset());

    it("reads one page newest first and says when there are older ones", async () => {
        db.findMany.mockResolvedValue(Array.from({ length: till.CLOSED_PAGE + 1 }, (_, i) => closedRow(100 - i)));
        const page = await till.closedShifts("v");
        expect(page.more).toBe(true);
        expect(page.shifts).toHaveLength(till.CLOSED_PAGE);
        expect(page.shifts[0]).toEqual({ shiftId: "s100", zNumber: 100, openedAt: "2026-11-29T09:00:00.000Z", closedAt: "2026-11-29T23:00:00.000Z", closedByName: "Lola", counted: 10_000, expected: 10_050, methodsDifference: 0, methodsCounted: 0 });
        const query = db.findMany.mock.calls[0]![0] as { where: Record<string, unknown>; orderBy: unknown; take: number };
        expect(query.where).toMatchObject({ venueId: "v", closedAt: { not: null } });
        expect(query.orderBy).toEqual({ zNumber: "desc" });
        expect(query.take).toBe(till.CLOSED_PAGE + 1);
    });

    it("continues below the last Z number shown, and ends", async () => {
        db.findMany.mockResolvedValue([closedRow(70)]);
        const page = await till.closedShifts("v", 71);
        expect(page).toMatchObject({ more: false, shifts: [{ zNumber: 70 }] });
        expect((db.findMany.mock.calls[0]![0] as { where: { zNumber: unknown } }).where.zNumber).toEqual({ not: null, lt: 71 });
    });
});
