/**
 * The tip pool at the till close. A venue that never picked a rule closes its
 * Z exactly as before and reads nobody's profile. One that pools shares the
 * shift's tips among the staff profiles that worked it - seen acting during
 * the shift or named on its checks - by their role's points; a Polaris account
 * or a device under its own name takes no share. The split is kept with the
 * close, so a copy prints what was handed out that night even after the rule
 * changes.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const SHIFT = "0196f1d2-0000-7000-8000-0000000000e1";
const OPENED = new Date("2026-11-29T17:00:00Z");

const db = vi.hoisted(() => ({
    tipPool: null as unknown,
    staff: vi.fn(async () => [] as Array<{ name: string; role: string }>),
    actors: vi.fn(async () => [] as Array<{ actorName: string }>),
    audit: vi.fn(async () => undefined),
    printShift: vi.fn(async () => "printed" as string),
    closing: null as null | { payload: unknown },
    shift: null as null | Record<string, unknown>
}));

vi.mock("@polaris/db", () => ({
    Prisma: { DbNull: "DbNull", PrismaClientKnownRequestError: class extends Error {} },
    prisma: {
        hospitalityShift: {
            findFirst: vi.fn(async () => ({ id: SHIFT, venueId: "v", float: 0, openedAt: OPENED, openedByName: "Lola" })),
            findUnique: vi.fn(async () => db.shift)
        },
        hospitalityOrder: { findMany: vi.fn(async () => [{ waiterName: "Ana", status: "paid", total: 7000, covers: 2, discount: null, taxIncluded: true, serviceBp: 0, lines: [], payments: [] }]) },
        hospitalityPayment: { count: vi.fn(async () => 0),
            findMany: vi.fn(async () => [
                { method: "cash", amount: 3000, tip: 300, rounding: 0, tendered: 0, byName: "Ana", order: { waiterName: "Ana" } },
                { method: "card", amount: 4000, tip: 701, rounding: 0, tendered: 0, byName: "Till 1", order: { waiterName: "" } }
            ])
        },
        hospitalityCashMove: { count: vi.fn(async () => 0), findMany: vi.fn(async () => []) },
        hospitalityAccountSettlement: { count: vi.fn(async () => 0), findMany: vi.fn(async () => []) },
        hospitalityGiftCardMove: { groupBy: vi.fn(async () => []) },
        hospitalityRefund: { count: vi.fn(async () => 0), findMany: vi.fn(async () => []) },
        hospitalityVenue: { findUnique: vi.fn(async () => ({ tenders: null, tipPool: db.tipPool })) },
        hospitalityStaff: { findMany: db.staff },
        hospitalityAuditEvent: { count: vi.fn(async () => 0), findFirst: vi.fn(async () => db.closing), findMany: db.actors },
        $transaction: vi.fn(async (run: (tx: unknown) => Promise<unknown>) => run({ hospitalityPayment: { count: vi.fn(async () => 0) }, hospitalityRefund: { count: vi.fn(async () => 0) }, hospitalityCashMove: { count: vi.fn(async () => 0) }, hospitalityAccountSettlement: { count: vi.fn(async () => 0) }, hospitalityShift: { updateMany: vi.fn(async () => ({ count: 1 })) } }))
    }
}));
vi.mock("@polaris/app-host", () => ({ host: {} }));
vi.mock("@polaris-app/hospitality/src/lib/live", () => ({ publishHospitalityChange: vi.fn() }));
vi.mock("@polaris-app/hospitality/src/lib/events", () => ({ shiftClosed: vi.fn() }));
vi.mock("@polaris-app/hospitality/src/lib/manager-alerts", () => ({ tellZClosed: vi.fn(async () => undefined) }));
vi.mock("@polaris-app/hospitality/src/lib/printing", () => ({
    printShift: db.printShift,
    quietly: async <T,>(_what: string, run: () => Promise<T>) => run().catch(() => null)
}));
vi.mock("@polaris-app/hospitality/src/lib/audit", async (load) => ({ ...(await load<object>()), audit: db.audit, nextNumber: vi.fn(async () => 12) }));

const till = await import("@polaris-app/hospitality/src/lib/till");

const manager = { id: "m", name: "Lola" };

describe("the tip pool at the close", () => {
    beforeEach(() => {
        db.tipPool = null;
        db.staff.mockReset();
        db.staff.mockResolvedValue([
            { name: "Ana", role: "waiter" },
            { name: "Eva", role: "kitchen" },
            { name: "Luis", role: "bar" },
            { name: "Paco", role: "waiter" }
        ]);
        db.actors.mockReset();
        // Eva marked dishes in the kitchen; Lola is a Polaris account; "Till 1" a device; Paco was off.
        db.actors.mockResolvedValue([{ actorName: "Eva" }, { actorName: "Lola" }, { actorName: "Till 1" }, { actorName: "Luis" }]);
        db.audit.mockClear();
        db.printShift.mockClear();
    });

    it("closes as it always did when the venue pools nothing, reading no profile", async () => {
        const closed = await till.closeShift("v", 3300, manager);
        expect(closed.report.tipSplit).toMatchObject({ rule: "none", mode: "equal", amount: 1001 });
        expect(closed.report.tipSplit.shares.map((x) => x.name)).toEqual(["Ana", "Till 1"]);
        expect(db.staff).not.toHaveBeenCalled();
        // The audit trail is read for the shift's voids, never for who acted during it.
        const queries = db.actors.mock.calls as unknown as Array<[{ where: Record<string, unknown> }]>;
        expect(queries.filter(([q]) => "actorName" in q.where)).toEqual([]);
    });

    it("shares the pool by points among the profiles that worked the shift", async () => {
        db.tipPool = { mode: "points" };
        const closed = await till.closeShift("v", 3300, manager);
        // Ana 1, Luis 1, Eva 0.5 of 10.01: 4.00, 4.00, 2.00 and the odd cent to the first largest remainder.
        expect(closed.report.tipSplit).toMatchObject({ rule: "points", mode: "points", amount: 1001 });
        expect(closed.report.tipSplit.shares).toEqual([{ name: "Ana", amount: 401 }, { name: "Eva", amount: 200 }, { name: "Luis", amount: 400 }]);
        expect([closed.report.tipsCash, closed.report.tipsCard]).toEqual([300, 701]);
        // Only what happened at this venue during the shift.
        expect(db.actors).toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining({ venueId: "v", at: expect.objectContaining({ gte: OPENED }) }) }));
        // The split is kept with the close and printed.
        expect(db.audit).toHaveBeenCalledWith(expect.anything(), manager, expect.objectContaining({ kind: "shift.close", payload: expect.objectContaining({ tipSplit: closed.report.tipSplit }) }));
        expect(db.printShift).toHaveBeenCalledWith(expect.objectContaining({ report: expect.objectContaining({ tipSplit: closed.report.tipSplit }) }), false);
    });

    it("shares among the people named on the payments when no profile worked it", async () => {
        db.tipPool = { mode: "equal" };
        db.staff.mockResolvedValue([]);
        const closed = await till.closeShift("v", 3300, manager);
        expect(closed.report.tipSplit.shares).toEqual([{ name: "Ana", amount: 501 }, { name: "Till 1", amount: 500 }]);
    });

    it("prints a copy with the split it closed with, whatever the rule says now", async () => {
        db.tipPool = { mode: "equal" };
        db.shift = { id: SHIFT, venueId: "v", float: 0, openedAt: OPENED, closedAt: new Date("2026-11-30T01:00:00Z"), zNumber: 12, openedByName: "Lola", closedByName: "Lola", counted: 3300, expected: 3300 };
        const kept = { amount: 1001, mode: "points", rule: "points", fellBack: false, shares: [{ name: "Ana", amount: 601 }, { name: "Eva", amount: 400 }] };
        db.closing = { payload: { zNumber: 12, carried: { count: 0, due: 0 }, tipSplit: kept } };
        await till.reprintZ(SHIFT, manager);
        expect(db.printShift).toHaveBeenCalledWith(expect.objectContaining({ report: expect.objectContaining({ tipSplit: kept }) }), true);
    });

    it("reads a stored split total: anything unreadable is worked out again", () => {
        expect(till.storedSplit(null)).toBeNull();
        expect(till.storedSplit({ mode: "random", amount: 1, shares: [] })).toBeNull();
        expect(till.storedSplit({ mode: "equal", amount: 10, shares: [{ name: "Ana", amount: 10 }, { name: 4, amount: 1 }] })).toEqual({
            amount: 10,
            mode: "equal",
            rule: "none",
            fellBack: false,
            shares: [{ name: "Ana", amount: 10 }]
        });
    });
});
