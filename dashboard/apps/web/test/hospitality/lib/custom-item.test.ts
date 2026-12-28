/**
 * An item that is not on the menu on a check: stored as a line of its own with
 * no product, taxed at the venue's rate, and counted in the totals like any line.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const ORDER = "0196f1d2-0000-7000-8000-0000000000c1";
const uuid = (n: number) => `0196f1d2-0000-7000-8000-${String(n).padStart(12, "0")}`;

type Row = Record<string, unknown> & { id: string };

class Refusal extends Error {
    constructor(readonly key: string) {
        super(key);
    }
}

const db = vi.hoisted(() => ({ lines: new Map<string, Record<string, unknown> & { id: string }>() }));

vi.mock("@polaris/db", () => {
    const lineTable = {
        createMany: async ({ data }: { data: Row[] }) => {
            for (const row of data) if (!db.lines.has(row.id)) db.lines.set(row.id, { status: "pending", sentAt: null, ...row });
            return { count: data.length };
        },
        findMany: async ({ where }: { where: { id?: { in: string[] } } }) => [...db.lines.values()].filter((r) => !where.id || where.id.in.includes(r.id)),
        updateMany: async () => ({ count: 0 })
    };
    return {
        Prisma: { DbNull: "DbNull", PrismaClientKnownRequestError: class extends Error {} },
        prisma: {
            hospitalityStation: { findMany: vi.fn(async () => []) },
            hospitalityOrder: { findUnique: vi.fn(async () => ({ id: ORDER, venueId: "v", status: "open", taxIncluded: true, tableId: null })) },
            hospitalityProduct: { findMany: vi.fn(async () => []) },
            hospitalityPriceOverride: { findMany: vi.fn(async () => []) },
            hospitalityOrderLine: lineTable,
            hospitalityVenue: { findUnique: vi.fn(async () => ({ country: "ES", taxRates: { reduced: 1000, standard: 2100 } })) },
            $transaction: vi.fn(async (run: (tx: unknown) => Promise<unknown>) => run({ hospitalityOrderLine: lineTable, hospitalityOrder: { findUnique: vi.fn(async () => null) } }))
        }
    };
});
vi.mock("@polaris/app-host", () => ({ host: { session: { requireUser: vi.fn(async () => ({ id: "u" })) } } }));
vi.mock("@polaris-app/hospitality/src/lib/outcome", () => ({ HospitalityRefusal: Refusal }));
vi.mock("@polaris-app/hospitality/src/lib/live", () => ({ publishHospitalityChange: vi.fn() }));
vi.mock("@polaris-app/hospitality/src/lib/events", () => ({ orderSent: vi.fn() }));
vi.mock("@polaris-app/hospitality/src/lib/audit", async (load) => ({ ...(await load<object>()), audit: vi.fn(async () => undefined), touchOrder: vi.fn(async () => undefined) }));

const orders = await import("@polaris-app/hospitality/src/lib/orders");
const { addLinesInput } = await import("@polaris-app/hospitality/src/model/order-schemas");
const { orderTotals } = await import("@polaris-app/hospitality/src/model/pricing");

const ana = { id: "ana", name: "Ana" };
const round = (taxClass: string) => addLinesInput.parse({ orderId: ORDER, lines: [{ id: uuid(100), quantity: 2, price: 1100, custom: { name: "Menaje roto", taxClass } }] });

describe("an item that is not on the menu", () => {
    beforeEach(() => db.lines.clear());

    it("goes on the check with its name, price and the venue's rate, and adds up like any line", async () => {
        await orders.addLines(round("standard"), ana);
        const row = db.lines.get(uuid(100))!;
        expect(row).toMatchObject({ productId: null, name: "Menaje roto", unitPrice: 1100, taxRateBp: 2100, quantity: 2 });
        const totals = orderTotals([{ ...(row as unknown as { unitPrice: number; taxRateBp: number; quantity: number }), status: "sent", modifiers: [], discount: null }], null, true, 0);
        expect(totals.total).toBe(2200);
    });

    it("is stored once however often the round is replayed", async () => {
        await orders.addLines(round("reduced"), ana);
        await orders.addLines(round("reduced"), ana);
        expect(db.lines.size).toBe(1);
    });

    it("is refused at a rate the venue does not have", async () => {
        await expect(orders.addLines(round("superReduced"), ana)).rejects.toMatchObject({ key: "orders.customRate" });
        expect(db.lines.size).toBe(0);
    });
});
