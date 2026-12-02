/**
 * A product priced at sale ("Varios") on a check: the line takes the amount
 * typed at the till, a round that leaves the amount out is refused by name,
 * and every other product keeps the menu's price whatever the device sends.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const ORDER = "0196f1d2-0000-7000-8000-0000000000c1";
const uuid = (n: number) => `0196f1d2-0000-7000-8000-${String(n).padStart(12, "0")}`;
const MISC = uuid(1);
const BEER = uuid(2);

type Row = Record<string, unknown> & { id: string };

class Refusal extends Error {
    constructor(readonly key: string, readonly values?: Record<string, unknown>) {
        super(key);
    }
}

const db = vi.hoisted(() => ({
    lines: new Map<string, Record<string, unknown> & { id: string }>(),
    products: [] as Array<Record<string, unknown> & { id: string }>
}));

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
            hospitalityProduct: { findMany: vi.fn(async ({ where }: { where: { id: { in: string[] } } }) => db.products.filter((p) => where.id.in.includes(p.id))) },
            hospitalityPriceOverride: { findMany: vi.fn(async () => []) },
            hospitalityOrderLine: lineTable,
            hospitalityVenue: { findUnique: vi.fn(async () => ({ taxRates: { reduced: 1000, standard: 2100 } })) },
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

const ana = { id: "ana", name: "Ana" };

const product = (id: string, name: string, extra: Record<string, unknown> = {}) => ({
    id, name, price: 250, available: true, taxClass: null, taxRateBp: 1000, modifiers: [], station: null, areaId: null, schedule: null, setMenu: null, openPrice: false, category: { station: "bar" }, ...extra
});

const line = (id: number, productId: string, extra: Record<string, unknown> = {}) => ({ id: uuid(id), productId, quantity: 1, course: 0, seat: 0, modifierIds: [], note: "", ...extra });

describe("a product priced at sale", () => {
    beforeEach(() => {
        db.lines.clear();
        db.products = [product(MISC, "Varios", { price: 0, openPrice: true }), product(BEER, "Caña")];
    });

    it("goes on the check at the amount typed at the till", async () => {
        await orders.addLines({ orderId: ORDER, lines: [line(100, MISC, { price: 1250, quantity: 2 })] }, ana);
        expect(db.lines.get(uuid(100))).toMatchObject({ name: "Varios", unitPrice: 1250, quantity: 2 });
    });

    it("is refused by name when the round carries no amount for it", async () => {
        await expect(orders.addLines({ orderId: ORDER, lines: [line(100, MISC)] }, ana)).rejects.toMatchObject({ key: "orders.openPriceNeeded", values: { name: "Varios" } });
        expect(db.lines.size).toBe(0);
    });

    it("never lets a device set the price of an ordinary product", async () => {
        await orders.addLines({ orderId: ORDER, lines: [line(100, BEER, { price: 1 })] }, ana);
        expect(db.lines.get(uuid(100))).toMatchObject({ name: "Caña", unitPrice: 250 });
    });

    it("validates the amount: whole cents, not negative, under the ceiling, and optional", () => {
        const parse = (price: unknown) => addLinesInput.safeParse({ orderId: ORDER, lines: [line(100, MISC, price === undefined ? {} : { price })] }).success;
        expect(parse(undefined)).toBe(true);
        expect(parse(1250)).toBe(true);
        expect(parse(-1)).toBe(false);
        expect(parse(12.5)).toBe(false);
        expect(parse(10_000_001)).toBe(false);
    });
});
