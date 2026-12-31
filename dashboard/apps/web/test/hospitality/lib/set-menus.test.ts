/**
 * A set menu taken at a table, against an in-memory store that keeps line ids
 * unique the way the database does: one line at the set price with the
 * supplements on it, one free line per dish at the dish's station and in the
 * course the set menu gives it, a replay that adds nothing, a dish sold out
 * that refuses the round by name, and "marchar" firing the dishes course by
 * course while the set menu's own line never reaches a station.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const ORDER = "0196f1d2-0000-7000-8000-0000000000c1";
const uuid = (n: number) => `0196f1d2-0000-7000-8000-${String(n).padStart(12, "0")}`;
const MENU = uuid(1);
const SALAD = uuid(2);
const STEAK = uuid(3);
const HAKE = uuid(4);
const FLAN = uuid(5);
const WINE = uuid(6);

type Row = Record<string, unknown> & { id: string; status?: string; sentAt?: Date | null; setOf?: string | null };

const db = vi.hoisted(() => ({
    lines: new Map<string, Row>(),
    products: [] as Array<Record<string, unknown> & { id: string }>,
    overrides: [] as { productId: string; price: number | null; available: boolean | null }[],
    audit: vi.fn(async (..._args: unknown[]) => undefined)
}));

vi.mock("@polaris/db", () => {
    const matches = (row: Row, where: Record<string, unknown>) =>
        Object.entries(where).every(([key, want]) => {
            const have = row[key] ?? null;
            if (want && typeof want === "object" && !(want instanceof Date)) {
                const w = want as { in?: unknown[]; not?: unknown };
                if (w.in) return w.in.includes(have);
                if ("not" in w) return have !== w.not;
            }
            return have === want;
        });
    const lineTable = {
        createMany: async ({ data }: { data: Row[] }) => {
            let count = 0;
            for (const row of data) {
                if (db.lines.has(row.id)) continue;
                db.lines.set(row.id, { status: "pending", sentAt: null, setOf: null, ...row });
                count += 1;
            }
            return { count };
        },
        findMany: async ({ where }: { where: Record<string, unknown> }) => [...db.lines.values()].filter((r) => matches(r, where)),
        updateMany: async ({ where, data }: { where: Record<string, unknown>; data: Record<string, unknown> }) => {
            const hit = [...db.lines.values()].filter((r) => matches(r, where));
            for (const row of hit) Object.assign(row, data);
            return { count: hit.length };
        }
    };
    return {
        Prisma: { DbNull: "DbNull", PrismaClientKnownRequestError: class extends Error {} },
        prisma: {
            hospitalityStation: { findMany: vi.fn(async () => []) },
            hospitalityOrder: { findUnique: vi.fn(async () => ({ id: ORDER, venueId: "v", status: "open", taxIncluded: true, tableId: null })) },
            hospitalityProduct: { findMany: vi.fn(async ({ where }: { where: { id: { in: string[] } } }) => db.products.filter((p) => where.id.in.includes(p.id))) },
            hospitalityPriceOverride: { findMany: vi.fn(async () => db.overrides) },
            hospitalityPrintJob: { create: vi.fn(async () => ({})), findMany: vi.fn(async () => []) },
            hospitalityOrderLine: lineTable,
            hospitalityVenue: { findUnique: vi.fn(async () => ({ taxRates: { reduced: 1000, standard: 2100 } })) },
            $transaction: vi.fn(async (run: (tx: unknown) => Promise<unknown>) => run({
                hospitalityPrintJob: { create: vi.fn(async () => ({})), findMany: vi.fn(async () => []) },
                hospitalityOrderLine: lineTable,
                hospitalityOrder: { findUnique: vi.fn(async () => null) },
                hospitalityVenue: { findUnique: vi.fn(async () => ({ prepStep: true, prepMode: "screen" })) },
                hospitalityStation: { findMany: vi.fn(async () => []) }
            }))
        }
    };
});
vi.mock("@polaris/app-host", () => ({ host: { session: { requireUser: vi.fn(async () => ({ id: "u" })) } } }));
vi.mock("@polaris-app/hospitality/src/lib/live", () => ({ publishHospitalityChange: vi.fn() }));
vi.mock("@polaris-app/hospitality/src/lib/events", () => ({ orderSent: vi.fn() }));
vi.mock("@polaris-app/hospitality/src/lib/audit", async (load) => ({ ...(await load<object>()), audit: db.audit, touchOrder: vi.fn(async () => undefined) }));

const orders = await import("@polaris-app/hospitality/src/lib/orders");
const { orderTotals } = await import("@polaris-app/hospitality/src/model/pricing");

const ana = { id: "ana", name: "Ana" };

const dish = (id: string, name: string, station: string | null, extra: Record<string, unknown> = {}) => ({
    id, name, price: 900, available: true, taxClass: null, taxRateBp: 1000, modifiers: [], station, areaId: null, schedule: null, setMenu: null, category: { station: "kitchen" }, ...extra
});

const SET_MENU = {
    courses: [
        { id: "first", name: "Primeros", course: 1, picks: 1, required: true, options: [{ productId: SALAD, supplement: 0 }] },
        { id: "second", name: "Segundos", course: 2, picks: 1, required: true, options: [{ productId: HAKE, supplement: 0 }, { productId: STEAK, supplement: 300 }] },
        { id: "dessert", name: "Postre", course: 3, picks: 1, required: true, options: [{ productId: FLAN, supplement: 0 }] },
        { id: "drink", name: "Bebida", course: 0, picks: 1, required: false, options: [{ productId: WINE, supplement: 0 }] }
    ]
};

const picks = (second = STEAK) => [
    { id: uuid(101), courseId: "first", productId: SALAD, modifierIds: [] },
    { id: uuid(102), courseId: "second", productId: second, modifierIds: [] },
    { id: uuid(103), courseId: "dessert", productId: FLAN, modifierIds: [] },
    { id: uuid(104), courseId: "drink", productId: WINE, modifierIds: [] }
];

const setLine = (set = picks(), id = uuid(100)) => ({ id, productId: MENU, quantity: 1, course: 0, seat: 2, modifierIds: [], note: "", set });

describe("a set menu on a check", () => {
    beforeEach(() => {
        db.lines.clear();
        db.overrides = [];
        db.audit.mockClear();
        db.products = [
            // The set menu pays its own class: the reduced 10 % of restaurant service, whatever its dishes pay.
            dish(MENU, "Menú del día", null, { price: 1450, taxClass: "reduced", taxRateBp: 2100, setMenu: SET_MENU }),
            dish(SALAD, "Ensalada mixta", null),
            dish(HAKE, "Merluza", null),
            dish(STEAK, "Entrecot", "grill"),
            dish(FLAN, "Flan", null),
            dish(WINE, "Copa de vino", null, { taxRateBp: 2100, category: { station: "bar" } })
        ];
    });

    it("is one line at the set price with its supplements, and a free line per dish at its own station and course", async () => {
        await orders.addLines({ orderId: ORDER, lines: [setLine()] }, ana);
        const rows = [...db.lines.values()];
        const head = rows.find((r) => r.id === uuid(100))!;
        expect(head).toMatchObject({ name: "Menú del día", unitPrice: 1450, taxRateBp: 1000, status: "set", course: 0, seat: 2 });
        expect(head.modifiers).toEqual([{ name: "Ensalada mixta", price: 0 }, { name: "Entrecot", price: 300 }, { name: "Flan", price: 0 }, { name: "Copa de vino", price: 0 }]);
        const dishes = rows.filter((r) => r.setOf === uuid(100));
        expect(dishes.map((r) => [r.id, r.name, r.station, r.course, r.unitPrice, r.seat, r.setName])).toEqual([
            [uuid(101), "Ensalada mixta", "kitchen", 1, 0, 2, "Menú del día"],
            [uuid(102), "Entrecot", "grill", 2, 0, 2, "Menú del día"],
            [uuid(103), "Flan", "kitchen", 3, 0, 2, "Menú del día"],
            [uuid(104), "Copa de vino", "bar", 0, 0, 2, "Menú del día"]
        ]);
        const totals = orderTotals(rows.map((r) => ({ unitPrice: r.unitPrice as number, quantity: r.quantity as number, taxRateBp: r.taxRateBp as number, modifiers: r.modifiers as never, discount: null })), null, true);
        expect(totals.total).toBe(1750);
        expect(totals.taxes.map((x) => x.rateBp)).toEqual([1000]);
    });

    it("adds nothing on a replay, the dishes included", async () => {
        await orders.addLines({ orderId: ORDER, lines: [setLine()] }, ana);
        await orders.addLines({ orderId: ORDER, lines: [setLine()] }, ana);
        expect(db.lines.size).toBe(5);
        expect(db.audit).toHaveBeenCalledTimes(1);
    });

    it("refuses the round by the dish's name when a chosen dish is sold out here, and takes the other dish of the course", async () => {
        db.overrides = [{ productId: STEAK, price: null, available: false }];
        await expect(orders.addLines({ orderId: ORDER, lines: [setLine()] }, ana)).rejects.toMatchObject({ key: "orders.soldOutNamed", values: { name: "Entrecot" } });
        expect(db.lines.size).toBe(0);
        await orders.addLines({ orderId: ORDER, lines: [setLine(picks(HAKE))] }, ana);
        expect([...db.lines.values()].find((r) => r.id === uuid(100))?.modifiers).toContainEqual({ name: "Merluza", price: 0 });
    });

    it("refuses a set menu missing a course, and choices sent for a product that is not a set menu", async () => {
        await expect(orders.addLines({ orderId: ORDER, lines: [setLine(picks().slice(1))] }, ana)).rejects.toMatchObject({ key: "setMenu.refused.incomplete", values: { name: "Menú del día" } });
        await expect(orders.addLines({ orderId: ORDER, lines: [{ ...setLine(), productId: FLAN }] }, ana)).rejects.toMatchObject({ key: "orders.modifiers" });
        expect(db.lines.size).toBe(0);
    });

    it("fires the drink and the first course on Send, the seconds on marchar, and never the set menu's own line", async () => {
        await orders.addLines({ orderId: ORDER, lines: [setLine()] }, ana);
        const first = await orders.fireLines(ORDER, null, ana, true);
        expect(first.sort()).toEqual([uuid(101), uuid(104)].sort());
        // The set menu is under way from its first dish: it keeps its price from then on.
        expect(db.lines.get(uuid(100))).toMatchObject({ status: "set" });
        expect(db.lines.get(uuid(100))?.sentAt).toBeInstanceOf(Date);
        expect(await orders.fireLines(ORDER, 2, ana)).toEqual([uuid(102)]);
        expect(await orders.fireLines(ORDER, 3, ana)).toEqual([uuid(103)]);
        expect(db.lines.get(uuid(100))?.status).toBe("set");
    });
});
