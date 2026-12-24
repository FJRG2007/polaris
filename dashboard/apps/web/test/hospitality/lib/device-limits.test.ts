/**
 * An admin's limits on one linked device: it opens no more tables than it is
 * allowed to keep open at once, and gives no discount above its ceiling, even
 * with a manager standing by. Only a real device row is limited; a person, or
 * an actor with no device row, is never counted.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const TABLE = "0196f1d2-0000-7000-8000-0000000000c1";
const ORDER = "0196f1d2-0000-7000-8000-0000000000c2";
const LINE = "0196f1d2-0000-7000-8000-0000000000c3";
const DEVICE = "0196f1d2-0000-7000-8000-0000000000c4";

const db = vi.hoisted(() => ({
    audit: vi.fn(async () => undefined),
    /** The device row the limits are read from; null is no row. */
    device: null as { id: string; maxOpenTables: number | null; maxDiscountBp: number | null } | null,
    /** Live checks this device already holds. */
    openCount: 0,
    count: vi.fn(),
    createMany: vi.fn(async (_args: unknown) => ({ count: 1 }))
}));

vi.mock("@polaris/db", () => {
    const tx = {
        hospitalityVenue: { findUnique: vi.fn(async () => ({ archivedAt: null })) },
        hospitalityDevice: { findFirst: vi.fn(async () => db.device) },
        hospitalityTable: { updateMany: vi.fn(async () => ({ count: 0 })) },
        hospitalityOrder: { count: db.count, createMany: db.createMany }
    };
    return {
        Prisma: { DbNull: "DbNull", PrismaClientKnownRequestError: class extends Error {} },
        prisma: {
            hospitalityDevice: { findFirst: vi.fn(async () => db.device) },
            hospitalityVenue: { findUnique: vi.fn(async () => ({ discountLimits: null })) },
            hospitalityTable: { findFirst: vi.fn(async () => ({ id: TABLE, room: { areaId: null } })) },
            hospitalityOrder: {
                // openOrder: no check stored with this id yet; setDiscount: the check being discounted.
                findUnique: vi.fn(async ({ select }: { select?: Record<string, unknown> }) =>
                    select?.lines
                        ? {
                              venueId: "v",
                              status: "open",
                              rewardKind: null,
                              rewardLineId: null,
                              lines: [{ id: LINE, unitPrice: 1000, quantity: 1, taxRateBp: 1000, modifiers: [], discount: null }]
                          }
                        : null
                ),
                findFirst: vi.fn(async () => null)
            },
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

const orders = await import("@polaris-app/hospitality/src/lib/orders");
const till = await import("@polaris-app/hospitality/src/lib/till");
const { deviceLimitsInput } = await import("@polaris-app/hospitality/src/model/device-schemas");
const { readOpenTables, readDiscountPercent } = await import("@polaris-app/hospitality/src/screens/device-limits-dialog");

const pda = { id: DEVICE, name: "PDA", device: true, venueId: "v" };
const waiter = { id: "u", name: "Ana" };
const open = (actor: object) =>
    orders.openOrder({ id: ORDER, venueId: "v", tableId: TABLE, label: "", covers: 2, takeaway: false } as never, actor as never);

beforeEach(() => {
    db.device = null;
    db.openCount = 0;
    db.count.mockReset().mockImplementation(async () => db.openCount);
    db.createMany.mockClear();
});

describe("a device's open-tables limit", () => {
    it("refuses a new table once the device holds its limit, and stores nothing", async () => {
        db.device = { id: DEVICE, maxOpenTables: 3, maxDiscountBp: null };
        db.openCount = 3;
        await expect(open(pda)).rejects.toMatchObject({ key: "devices.limits.openTablesReached", values: { max: 3 } });
        expect(db.count).toHaveBeenCalledWith({ where: { venueId: "v", deviceId: DEVICE, status: { in: ["open", "billed"] } } });
        expect(db.createMany).not.toHaveBeenCalled();
    });

    it("opens the table under the limit and stores which device opened it", async () => {
        db.device = { id: DEVICE, maxOpenTables: 3, maxDiscountBp: null };
        db.openCount = 2;
        await expect(open(pda)).resolves.toBe(ORDER);
        expect(db.createMany.mock.calls[0]?.[0]).toMatchObject({ data: [{ deviceId: DEVICE, waiterId: null }] });
    });

    it("counts nothing for a device with no limit", async () => {
        db.device = { id: DEVICE, maxOpenTables: null, maxDiscountBp: null };
        await expect(open(pda)).resolves.toBe(ORDER);
        expect(db.count).not.toHaveBeenCalled();
    });

    it("limits nothing when the actor has no device row", async () => {
        await expect(open(pda)).resolves.toBe(ORDER);
        expect(db.count).not.toHaveBeenCalled();
        expect(db.createMany.mock.calls[0]?.[0]).toMatchObject({ data: [{ deviceId: null }] });
    });

    it("never counts a person signed in", async () => {
        db.device = { id: DEVICE, maxOpenTables: 1, maxDiscountBp: null };
        db.openCount = 5;
        await expect(open(waiter)).resolves.toBe(ORDER);
        expect(db.count).not.toHaveBeenCalled();
        expect(db.createMany.mock.calls[0]?.[0]).toMatchObject({ data: [{ deviceId: null, waiterId: "u" }] });
    });
});

describe("a device's discount ceiling", () => {
    /** Stands in for the manager: records that it was asked, then stops before anything is written. */
    const approve = vi.fn(async (): Promise<never> => {
        throw new Error("asked");
    });
    const half = (actor: object = pda) =>
        till.setDiscount({ orderId: ORDER, lineId: LINE, discount: { kind: "percent", value: 5000, reason: "Regular" } } as never, actor as never, approve);

    beforeEach(() => {
        approve.mockClear();
    });

    it("refuses above the ceiling before any manager is asked", async () => {
        db.device = { id: DEVICE, maxOpenTables: null, maxDiscountBp: 1250 };
        await expect(half()).rejects.toMatchObject({ key: "devices.limits.discountOver", values: { max: "12.5" } });
        expect(approve).not.toHaveBeenCalled();
    });

    it("passes on to the venue's approval within the ceiling", async () => {
        db.device = { id: DEVICE, maxOpenTables: null, maxDiscountBp: 5000 };
        await expect(half()).rejects.toThrow("asked");
        expect(approve).toHaveBeenCalledTimes(1);
    });

    it("passes on when the device has no ceiling, or the actor is a person", async () => {
        db.device = { id: DEVICE, maxOpenTables: null, maxDiscountBp: null };
        await expect(half()).rejects.toThrow("asked");
        db.device = { id: DEVICE, maxOpenTables: null, maxDiscountBp: 0 };
        await expect(half(waiter)).rejects.toThrow("asked");
        expect(approve).toHaveBeenCalledTimes(2);
    });
});

describe("the limits an admin types", () => {
    it("holds the server schema to whole tables 1-500 and 0-100 %", () => {
        const base = { id: DEVICE };
        expect(deviceLimitsInput.safeParse({ ...base, maxOpenTables: null, maxDiscountBp: null }).success).toBe(true);
        expect(deviceLimitsInput.safeParse({ ...base, maxOpenTables: 500, maxDiscountBp: 10_000 }).success).toBe(true);
        expect(deviceLimitsInput.safeParse({ ...base, maxOpenTables: 0, maxDiscountBp: null }).success).toBe(false);
        expect(deviceLimitsInput.safeParse({ ...base, maxOpenTables: 501, maxDiscountBp: null }).success).toBe(false);
        expect(deviceLimitsInput.safeParse({ ...base, maxOpenTables: 2.5, maxDiscountBp: null }).success).toBe(false);
        expect(deviceLimitsInput.safeParse({ ...base, maxOpenTables: null, maxDiscountBp: 10_001 }).success).toBe(false);
        expect(deviceLimitsInput.safeParse({ ...base, maxOpenTables: null, maxDiscountBp: -1 }).success).toBe(false);
        expect(deviceLimitsInput.safeParse({ id: "x", maxOpenTables: null, maxDiscountBp: null }).success).toBe(false);
    });

    it("reads the open-tables field: empty is no limit, anything but 1-500 is unreadable", () => {
        expect(readOpenTables("")).toBeNull();
        expect(readOpenTables("  ")).toBeNull();
        expect(readOpenTables(" 4 ")).toBe(4);
        expect(readOpenTables("500")).toBe(500);
        for (const bad of ["0", "501", "2.5", "-1", "abc", "1e2"]) expect(readOpenTables(bad)).toBeUndefined();
    });

    it("reads the discount field in either notation, with or without %", () => {
        expect(readDiscountPercent("")).toBeNull();
        expect(readDiscountPercent("10")).toBe(1000);
        expect(readDiscountPercent("12,5")).toBe(1250);
        expect(readDiscountPercent("12.5 %")).toBe(1250);
        expect(readDiscountPercent("0")).toBe(0);
        expect(readDiscountPercent("100%")).toBe(10_000);
        for (const bad of ["100.01", "101", "-5", "12,345", "1.2.3", "abc"]) expect(readDiscountPercent(bad)).toBeUndefined();
    });
});
