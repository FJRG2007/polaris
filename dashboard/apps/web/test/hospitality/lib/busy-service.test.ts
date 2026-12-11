/**
 * Service at its worst moment, against an in-memory store that keeps line ids
 * unique the way the database does. Two waiters adding to the same table at
 * once keep every line, once, and the check adds up in whole cents. A retry of
 * either round adds nothing. An item sold out while it sat in a waiter's round
 * refuses that round by name and writes nothing, so the round can be sent
 * again without it.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const ORDER = "0196f1d2-0000-7000-8000-0000000000c1";

type Row = { id: string; orderId: string; productId: string; name: string; unitPrice: number; taxRateBp: number; quantity: number; modifiers: unknown[] };

const db = vi.hoisted(() => ({
    lines: new Map<string, Row>(),
    products: [] as { id: string; name: string; price: number; available: boolean; taxClass: string | null; taxRateBp: number; modifiers: unknown[]; station: string | null; category: { station: string } }[],
    overrides: [] as { productId: string; price: number | null; available: boolean | null }[],
    audit: vi.fn(async () => undefined)
}));

vi.mock("@polaris/db", () => {
    const tick = () => new Promise((resolve) => setTimeout(resolve, 0));
    const createMany = async ({ data }: { data: Row[] }) => {
        // Yields first, so two rounds sent together interleave as they would on the server.
        await tick();
        let count = 0;
        for (const row of data) {
            if (db.lines.has(row.id)) continue;
            db.lines.set(row.id, row);
            count += 1;
        }
        return { count };
    };
    return {
        Prisma: { DbNull: "DbNull", PrismaClientKnownRequestError: class extends Error {} },
        prisma: {
            hospitalityStation: { findMany: vi.fn(async () => []) },
            hospitalityOrder: { findUnique: vi.fn(async () => ({ id: ORDER, venueId: "v", status: "open", taxIncluded: true })) },
            hospitalityProduct: { findMany: vi.fn(async ({ where }: { where: { id: { in: string[] } } }) => db.products.filter((p) => where.id.in.includes(p.id))) },
            hospitalityPriceOverride: { findMany: vi.fn(async () => db.overrides) },
            hospitalityOrderLine: { findMany: vi.fn(async ({ where }: { where: { id: { in: string[] } } }) => where.id.in.filter((id) => db.lines.has(id)).map((id) => ({ id }))) },
            hospitalityVenue: { findUnique: vi.fn(async () => ({ taxRates: null })) },
            $transaction: vi.fn(async (run: (tx: unknown) => Promise<unknown>) => run({ hospitalityOrderLine: { createMany }, hospitalityOrder: { findUnique: vi.fn(async () => null) } }))
        }
    };
});
vi.mock("@polaris/app-host", () => ({ host: { session: { requireUser: vi.fn(async () => ({ id: "u" })) } } }));
vi.mock("@polaris-app/hospitality/src/lib/live", () => ({ publishHospitalityChange: vi.fn() }));
vi.mock("@polaris-app/hospitality/src/lib/audit", async (load) => ({ ...(await load<object>()), audit: db.audit, touchOrder: vi.fn(async () => undefined) }));

const orders = await import("@polaris-app/hospitality/src/lib/orders");
const { orderTotals } = await import("@polaris-app/hospitality/src/model/pricing");

const ana = { id: "ana", name: "Ana" };
const luis = { id: "luis", name: "Luis" };
const product = (id: string, name: string, price: number, available = true) => ({ id, name, price, available, taxClass: null, taxRateBp: 1000, modifiers: [], station: null, areaId: null, schedule: null, category: { station: "kitchen" } });
const line = (id: string, productId: string, quantity = 1) => ({ id: `0196f1d2-0000-7000-8000-${id.padStart(12, "0")}`, productId, quantity, course: 0, seat: 0, modifierIds: [], note: "" });

describe("hospitality busy service", () => {
    beforeEach(() => {
        db.lines.clear();
        db.overrides = [];
        db.audit.mockClear();
        db.products = [product("p-beer", "Caña", 180), product("p-tapa", "Tapa de tortilla", 350), product("p-wine", "Copa de rioja", 333)];
    });

    it("two waiters adding to one table at the same moment keep every line once, and the total is exact", async () => {
        const anaRound = [line("a1", "p-beer", 3), line("a2", "p-tapa")];
        const luisRound = [line("b1", "p-wine", 3), line("b2", "p-beer")];
        await Promise.all([
            orders.addLines({ orderId: ORDER, lines: anaRound }, ana),
            orders.addLines({ orderId: ORDER, lines: luisRound }, luis),
            // A retry of Ana's round arriving with Luis's: nothing twice.
            orders.addLines({ orderId: ORDER, lines: anaRound }, ana)
        ]);
        const stored = [...db.lines.values()];
        expect(stored.map((r) => r.id).sort()).toEqual([...anaRound, ...luisRound].map((l) => l.id).sort());
        const totals = orderTotals(stored.map((r) => ({ ...r, modifiers: [], discount: null, status: "pending" })), null, true);
        expect(totals.total).toBe(3 * 180 + 350 + 3 * 333 + 180);
        expect(Number.isInteger(totals.total)).toBe(true);
        expect(totals.taxes.reduce((s, x) => s + x.base + x.amount, 0)).toBe(totals.total);
    });

    it("a hundred rounds from four devices at once lose and duplicate nothing", async () => {
        const rounds = Array.from({ length: 100 }, (_, i) => [line(`${i}01`, "p-beer"), line(`${i}02`, "p-wine", 1 + (i % 3))]);
        await Promise.all(rounds.flatMap((round, i) => [orders.addLines({ orderId: ORDER, lines: round }, i % 2 ? ana : luis), ...(i % 4 === 0 ? [orders.addLines({ orderId: ORDER, lines: round }, ana)] : [])]));
        expect(db.lines.size).toBe(200);
        const expected = rounds.reduce((s, _r, i) => s + 180 + 333 * (1 + (i % 3)), 0);
        const totals = orderTotals([...db.lines.values()].map((r) => ({ ...r, modifiers: [], discount: null, status: "pending" })), null, true);
        expect(totals.total).toBe(expected);
    });

    it("an item 86'd while it sat in the round refuses the round by name and writes nothing", async () => {
        db.products[1] = product("p-tapa", "Tapa de tortilla", 350, false);
        await expect(orders.addLines({ orderId: ORDER, lines: [line("c1", "p-beer"), line("c2", "p-tapa")] }, ana)).rejects.toMatchObject({ key: "orders.soldOutNamed", values: { name: "Tapa de tortilla" } });
        expect(db.lines.size).toBe(0);
        expect(db.audit).not.toHaveBeenCalled();
        // The same round, the sold-out item taken off, goes through with its own ids.
        await orders.addLines({ orderId: ORDER, lines: [line("c1", "p-beer")] }, ana);
        expect([...db.lines.values()].map((r) => r.name)).toEqual(["Caña"]);
    });

    it("sold out only in this venue (its own override) is refused the same way", async () => {
        db.overrides = [{ productId: "p-beer", price: null, available: false }];
        await expect(orders.addLines({ orderId: ORDER, lines: [line("d1", "p-beer")] }, ana)).rejects.toMatchObject({ key: "orders.soldOutNamed", values: { name: "Caña" } });
    });

    it("a product deleted from the menu is refused without a name to give", async () => {
        await expect(orders.addLines({ orderId: ORDER, lines: [line("e1", "p-gone")] }, ana)).rejects.toMatchObject({ key: "orders.soldOut" });
    });
});
