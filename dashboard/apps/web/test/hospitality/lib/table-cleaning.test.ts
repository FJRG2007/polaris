/**
 * A table left to clean: marking it clean clears it once and audits who did
 * it; a clean table is left alone; a linked device cannot touch another
 * venue's table; the next guests sitting down clear it too.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const TABLE = "0196f1d2-0000-7000-8000-0000000000b1";
const ORDER = "0196f1d2-0000-7000-8000-0000000000b2";

const db = vi.hoisted(() => ({
    audit: vi.fn(async () => undefined),
    table: { dirtySince: new Date("2026-11-28T12:00:00Z") as Date | null, room: { venueId: "v" } },
    updateMany: vi.fn(async () => ({ count: 1 }))
}));

vi.mock("@polaris/db", () => {
    const tx = {
        hospitalityTable: { updateMany: db.updateMany },
        hospitalityVenue: { findUnique: vi.fn(async () => ({ pricesIncludeTax: true })) },
        hospitalityOrder: { createMany: vi.fn(async () => ({ count: 1 })) }
    };
    return {
        Prisma: { DbNull: "DbNull", PrismaClientKnownRequestError: class extends Error {} },
        prisma: {
            hospitalityTable: { findUnique: vi.fn(async () => db.table), findFirst: vi.fn(async () => ({ id: TABLE })) },
            hospitalityOrder: { findUnique: vi.fn(async () => null), findFirst: vi.fn(async () => null) },
            $transaction: vi.fn(async (run: (t: unknown) => Promise<unknown>) => run(tx))
        }
    };
});
vi.mock("@polaris-app/hospitality/src/lib/live", () => ({ publishHospitalityChange: vi.fn() }));
vi.mock("@polaris-app/hospitality/src/lib/audit", async (load) => ({ ...(await load<object>()), audit: db.audit }));

const orders = await import("@polaris-app/hospitality/src/lib/orders");
const waiter = { id: "u", name: "Ana" };

describe("hospitality tables left to clean", () => {
    beforeEach(() => {
        db.table = { dirtySince: new Date("2026-11-28T12:00:00Z"), room: { venueId: "v" } };
        db.audit.mockClear();
        db.updateMany.mockClear();
    });

    it("marks a table clean once and audits it", async () => {
        await orders.markTableClean(TABLE, waiter);
        expect(db.updateMany).toHaveBeenCalledWith({ where: { id: TABLE, dirtySince: { not: null } }, data: { dirtySince: null } });
        expect(db.audit).toHaveBeenCalledWith(expect.anything(), waiter, expect.objectContaining({ kind: "table.clean", subjectId: TABLE, venueId: "v" }));
    });

    it("leaves a clean table alone", async () => {
        db.table.dirtySince = null;
        await orders.markTableClean(TABLE, waiter);
        expect(db.updateMany).not.toHaveBeenCalled();
        expect(db.audit).not.toHaveBeenCalled();
    });

    it("a linked device cannot clean another venue's table", async () => {
        await expect(orders.markTableClean(TABLE, { id: "d", name: "Bar", device: true, venueId: "other" })).rejects.toMatchObject({ key: "orders.gone" });
        expect(db.updateMany).not.toHaveBeenCalled();
    });

    it("the next guests sitting down clear it", async () => {
        await orders.openOrder({ id: ORDER, venueId: "v", tableId: TABLE, label: "", covers: 2, takeaway: false }, waiter);
        expect(db.updateMany).toHaveBeenCalledWith({ where: { id: TABLE, dirtySince: { not: null } }, data: { dirtySince: null } });
    });
});
