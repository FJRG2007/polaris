/**
 * Menus and extras taken at a table, against an in-memory store that keeps
 * line ids unique the way the database does: extras priced by the server
 * (double meat, a removal, a shared group, the venue's own price), an option
 * sold out refused by name, an extra made at another station as a free line
 * of its own, the weekend price of a daily menu, a group menu's minimum, and a
 * buffet - per person by tier, rounds within their limits, leftovers.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const ORDER = "0196f1d2-0000-7000-8000-0000000000c1";
const VENUE = "0196f1d2-0000-7000-8000-0000000000f1";
const uuid = (n: number) => `0196f1d2-0000-7000-8000-${String(n).padStart(12, "0")}`;
const BURGER = uuid(1);
const BUFFET = uuid(3);
const NIGIRI = uuid(4);
const MAKI = uuid(5);
const DAILY = uuid(6);
const SUSHI_CAT = uuid(7);

type Row = Record<string, unknown> & { id: string; status?: string; sentAt?: Date | null; setOf?: string | null };

const db = vi.hoisted(() => ({
    lines: new Map<string, Row>(),
    products: [] as Array<Record<string, unknown> & { id: string }>,
    sets: [] as Array<{ id: string; groups: unknown }>,
    soldOut: [] as string[],
    audit: vi.fn(async (..._args: unknown[]) => undefined)
}));

vi.mock("@polaris/db", () => {
    const matches = (row: Row, where: Record<string, unknown>) =>
        Object.entries(where).every(([key, want]) => {
            const have = row[key] ?? null;
            if (want && typeof want === "object" && !(want instanceof Date)) {
                const w = want as { in?: unknown[]; not?: unknown; gt?: number };
                if (w.in) return w.in.includes(have);
                if ("not" in w) return have !== w.not;
                if ("gt" in w) return typeof have === "number" && have > (w.gt as number);
            }
            return have === want;
        });
    const lineTable = {
        createMany: async ({ data }: { data: Row[] }) => {
            let count = 0;
            for (const row of data) {
                if (db.lines.has(row.id)) continue;
                db.lines.set(row.id, { status: "pending", sentAt: null, setOf: null, round: 0, createdAt: new Date(), ...row });
                count += 1;
            }
            return { count };
        },
        findMany: async ({ where }: { where: Record<string, unknown> }) => [...db.lines.values()].filter((r) => matches(r, where)),
        findFirst: async ({ where }: { where: Record<string, unknown> }) => [...db.lines.values()].filter((r) => matches(r, where)).sort((a, b) => (b.round as number) - (a.round as number))[0] ?? null,
        count: async ({ where }: { where: Record<string, unknown> }) => [...db.lines.values()].filter((r) => matches(r, where)).length,
        updateMany: async ({ where, data }: { where: Record<string, unknown>; data: Record<string, unknown> }) => {
            const hit = [...db.lines.values()].filter((r) => matches(r, where));
            for (const row of hit) Object.assign(row, data);
            return { count: hit.length };
        }
    };
    const productTable = {
        findMany: vi.fn(async ({ where }: { where: { id: { in: string[] } } }) => db.products.filter((p) => where.id.in.includes(p.id))),
        findUnique: vi.fn(async ({ where }: { where: { id: string } }) => db.products.find((p) => p.id === where.id) ?? null)
    };
    const venueRow = () => ({ taxRates: { reduced: 1000, standard: 2100 }, soldOutOptions: db.soldOut, timeZone: "Europe/Madrid", country: "ES", prepStep: true, prepMode: "screen" });
    return {
        Prisma: { DbNull: "DbNull", PrismaClientKnownRequestError: class extends Error {} },
        prisma: {
            hospitalityStation: { findMany: vi.fn(async () => []) },
            hospitalityOrder: { findUnique: vi.fn(async () => ({ id: ORDER, venueId: VENUE, status: "open", taxIncluded: true, tableId: null })) },
            hospitalityProduct: productTable,
            hospitalityPriceOverride: { findMany: vi.fn(async () => []) },
            hospitalityAreaOverride: { findMany: vi.fn(async () => []) },
            hospitalityModifierSet: { findMany: vi.fn(async ({ where }: { where: { id: { in: string[] } } }) => db.sets.filter((s) => where.id.in.includes(s.id))) },
            hospitalityPrintJob: { create: vi.fn(async () => ({})), findMany: vi.fn(async () => []) },
            hospitalityOrderLine: lineTable,
            hospitalityVenue: { findUnique: vi.fn(async () => venueRow()) },
            $transaction: vi.fn(async (run: (tx: unknown) => Promise<unknown>) => run({
                hospitalityPrintJob: { create: vi.fn(async () => ({})), findMany: vi.fn(async () => []) },
                hospitalityOrderLine: lineTable,
                hospitalityProduct: productTable,
                hospitalityOrder: { findUnique: vi.fn(async () => null) },
                hospitalityVenue: { findUnique: vi.fn(async () => venueRow()) },
                hospitalityStation: { findMany: vi.fn(async () => []) }
            }))
        }
    };
});
vi.mock("@polaris/app-host", () => ({ host: { session: { requireUser: vi.fn(async () => ({ id: "u" })) } } }));
vi.mock("@polaris-app/hospitality/src/lib/live", () => ({ publishHospitalityChange: vi.fn() }));
vi.mock("@polaris-app/hospitality/src/lib/events", () => ({ orderSent: vi.fn() }));
vi.mock("@polaris-app/hospitality/src/lib/stock", () => ({ takeStock: vi.fn(async () => undefined) }));
vi.mock("@polaris-app/hospitality/src/lib/pricing", async (load) => ({ ...(await load<object>()), repriceOrder: vi.fn(async () => undefined) }));
vi.mock("@polaris-app/hospitality/src/lib/audit", async (load) => ({ ...(await load<object>()), audit: db.audit, touchOrder: vi.fn(async () => undefined) }));

const orders = await import("@polaris-app/hospitality/src/lib/orders");
const pricing = await import("@polaris-app/hospitality/src/lib/pricing");
const { prisma } = await import("@polaris/db");
const { orderTotals } = await import("@polaris-app/hospitality/src/model/pricing");

const ana = { id: "ana", name: "Ana" };

const product = (id: string, name: string, extra: Record<string, unknown> = {}) => ({
    id, name, price: 500, available: true, taxClass: null, taxRateBp: 1000, modifiers: [], modifierSets: [], station: null, areaId: null, schedule: null, setMenu: null, buffet: null, dayPrices: null, categoryId: uuid(90), category: { station: "kitchen" }, ...extra
});

const BURGER_GROUPS = [
    { id: "patty", name: "Patty", min: 1, max: 1, options: [{ id: "beef", name: "Beef", price: 0 }] },
    { id: "point", name: "Cooking", min: 1, max: 1, when: "beef", options: [{ id: "rare", name: "Rare", price: 0 }] },
    { id: "extras", name: "Extras", min: 0, max: 4, repeat: true, options: [{ id: "meat", name: "Extra meat", price: 100, prices: { [VENUE]: 120 } }, { id: "egg", name: "Egg", price: 100 }, { id: "fries", name: "Fries", price: 250, station: "fryer" }] },
    { id: "without", name: "Without", min: 0, max: 2, options: [{ id: "onion", name: "onion", price: 0, remove: true }] }
];
const SAUCES = { id: uuid(80), groups: [{ id: "sauces", name: "Sauces", min: 0, max: 3, free: 1, options: [{ id: "bbq", name: "BBQ", price: 50 }, { id: "mayo", name: "Mayo", price: 50 }] }] };

const line = (modifierIds: string[], id = uuid(100), productId = BURGER, quantity = 1) => ({ id, productId, quantity, course: 1, seat: 0, modifierIds, note: "" });
const totalOf = (rows: Row[]) => orderTotals(rows.map((r) => ({ unitPrice: r.unitPrice as number, quantity: r.quantity as number, taxRateBp: r.taxRateBp as number, modifiers: r.modifiers as never, discount: null, status: r.status as string })), null, true).total;

beforeEach(() => {
    db.lines.clear();
    db.soldOut = [];
    db.sets = [SAUCES];
    db.audit.mockClear();
    db.products = [product(BURGER, "Burger", { modifiers: BURGER_GROUPS, modifierSets: [SAUCES.id] })];
});
afterEach(() => vi.useRealTimers());

describe("extras on a check, priced by the server", () => {
    it("charges double meat at the venue's own price, keeps a removal free, and the first shared sauce free", async () => {
        await orders.addLines({ orderId: ORDER, lines: [line(["beef", "rare", "meat", "meat", "onion", "bbq", "mayo"])] }, ana);
        const head = db.lines.get(uuid(100))!;
        expect(head.modifiers).toEqual([
            { id: "beef", name: "Beef", price: 0 },
            { id: "rare", name: "Rare", price: 0 },
            { id: "meat", name: "Extra meat", price: 240, count: 2 },
            { id: "onion", name: "onion", price: 0, remove: true },
            { id: "bbq", name: "BBQ", price: 0, paid: 0 },
            { id: "mayo", name: "Mayo", price: 50 }
        ]);
        // 5 + 2 x 1,20 + 0,50: nothing the device said about prices counts.
        expect(totalOf([...db.lines.values()])).toBe(790);
    });

    it("keeps the free pick free and reprices the paid units when the check moves to an area with its own option price", async () => {
        const TERRACE = uuid(70);
        db.products[0] = { ...db.products[0]!, modifiers: BURGER_GROUPS.map((g) => (g.id !== "extras" ? g : { ...g, options: g.options.map((o) => (o.id !== "meat" ? o : { ...o, prices: { [VENUE]: 120, [TERRACE]: 150 } })) })) };
        db.sets = [{ id: SAUCES.id, groups: [{ ...SAUCES.groups[0]!, options: SAUCES.groups[0]!.options.map((o) => ({ ...o, prices: { [TERRACE]: 70 } })) }] }];
        await orders.addLines({ orderId: ORDER, lines: [line(["beef", "rare", "meat", "meat", "bbq", "mayo"])] }, ana);
        const stored = db.lines.get(uuid(100))!;
        expect(stored.modifiers).toContainEqual({ id: "bbq", name: "BBQ", price: 0, paid: 0 });
        const terrace = { id: TERRACE, menuMode: "shared", surchargeKind: "none", surchargeValue: 0, minimumSpend: 0 };
        const preview = await pricing.previewReprice(prisma as never, VENUE, [{ ...(stored as object), productId: BURGER, surcharge: 0, remakeOf: null } as never], terrace);
        expect(preview.changes).toHaveLength(1);
        expect(preview.changes[0]!.modifiers).toEqual(expect.arrayContaining([
            { id: "meat", name: "Extra meat", price: 300, count: 2 },
            { id: "bbq", name: "BBQ", price: 0, paid: 0 },
            { id: "mayo", name: "Mayo", price: 70 }
        ]));
        // 2 x 1,20 + 0,50 at the venue; 2 x 1,50 + 0,70 on the terrace.
        expect(preview.difference).toBe(300 + 70 - 240 - 50);
        await prisma.$transaction((tx) => pricing.applyReprice(tx as never, preview));
        expect(db.lines.get(uuid(100))!.modifiers).toEqual(preview.changes[0]!.modifiers);
    });

    it("refuses a missing cooking point, a sold-out extra by its name, and an option of another product", async () => {
        await expect(orders.addLines({ orderId: ORDER, lines: [line(["beef"])] }, ana)).rejects.toMatchObject({ key: "orders.modifiers" });
        db.soldOut = ["egg"];
        await expect(orders.addLines({ orderId: ORDER, lines: [line(["beef", "rare", "egg"])] }, ana)).rejects.toMatchObject({ key: "orders.soldOutNamed", values: { name: "Egg" } });
        await expect(orders.addLines({ orderId: ORDER, lines: [line(["beef", "rare", "forged"])] }, ana)).rejects.toMatchObject({ key: "orders.modifiers" });
        expect(db.lines.size).toBe(0);
    });

    it("sends an extra made elsewhere to its station as a free line tied to the dish, once on a replay", async () => {
        await orders.addLines({ orderId: ORDER, lines: [line(["beef", "rare", "fries", "fries"], uuid(100), BURGER, 2)] }, ana);
        await orders.addLines({ orderId: ORDER, lines: [line(["beef", "rare", "fries", "fries"], uuid(100), BURGER, 2)] }, ana);
        const rows = [...db.lines.values()];
        expect(rows).toHaveLength(2);
        const side = rows.find((r) => r.setOf === uuid(100))!;
        expect(side).toMatchObject({ name: "Fries", station: "fryer", unitPrice: 0, quantity: 4, setName: "Burger" });
        expect(side.id).toBe(orders.childId(uuid(100), "fries"));
        expect(side.id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-8[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
        // The dish carries the money: 2 x (5 + 2 x 2,50).
        expect(totalOf(rows)).toBe(2000);
    });

    it("fires the side with its dish, each at its own station", async () => {
        await orders.addLines({ orderId: ORDER, lines: [line(["beef", "rare", "fries"])] }, ana);
        const fired = await orders.fireLines(ORDER, null, ana);
        expect(fired.sort()).toEqual([uuid(100), orders.childId(uuid(100), "fries")].sort());
    });
});

describe("menus by day", () => {
    const daily = () =>
        product(DAILY, "Menú del día", {
            price: 1250,
            dayPrices: [{ days: [0, 6], from: null, to: null, price: 1500 }],
            setMenu: { kind: "group", minQuantity: 2, courses: [{ id: "c", name: "Plato", course: 1, picks: 1, required: true, options: [{ productId: BURGER, supplement: 0 }] }] }
        });

    it("charges the weekend price on a Saturday and the weekday price on a Wednesday, and holds a group menu to its minimum", async () => {
        db.products.push(daily());
        const set = (id: string, quantity: number) => ({ id, productId: DAILY, quantity, course: 0, seat: 0, modifierIds: [], note: "", set: [{ id: uuid(Number(id.slice(-3)) + 500), courseId: "c", productId: BURGER, modifierIds: ["beef", "rare"] }] });
        vi.useFakeTimers({ toFake: ["Date"] });
        vi.setSystemTime(new Date("2026-12-05T12:00:00Z"));
        await expect(orders.addLines({ orderId: ORDER, lines: [set(uuid(200), 1)] }, ana)).rejects.toMatchObject({ key: "setMenu.refused.minimum", values: { count: 2 } });
        await orders.addLines({ orderId: ORDER, lines: [set(uuid(201), 2)] }, ana);
        expect(db.lines.get(uuid(201))).toMatchObject({ unitPrice: 1500, status: "set" });
        vi.setSystemTime(new Date("2026-12-09T12:00:00Z"));
        await orders.addLines({ orderId: ORDER, lines: [set(uuid(202), 2)] }, ana);
        expect(db.lines.get(uuid(202))).toMatchObject({ unitPrice: 1250 });
    });
});

describe("buffet libre", () => {
    const BUFFET_CONFIG = { baseName: "Adult", tiers: [{ id: "kid", name: "Kids", price: 995 }], minutes: 90, drinksIncluded: false, categoryIds: [SUSHI_CAT], productIds: [], perRound: 3, maxRounds: 2, roundGap: 0, wasteCharge: 150 };
    beforeEach(() => {
        db.products.push(
            product(BUFFET, "Sushi buffet", { price: 1995, buffet: BUFFET_CONFIG }),
            product(NIGIRI, "Nigiri", { categoryId: SUSHI_CAT, price: 300 }),
            product(MAKI, "Maki", { categoryId: SUSHI_CAT, price: 400, category: { station: "sushi" } })
        );
    });
    const people = async () => {
        await orders.addLines({ orderId: ORDER, lines: [{ ...line(["base"], uuid(300), BUFFET, 2) }, { ...line(["kid"], uuid(301), BUFFET, 1) }] }, ana);
    };
    const round = (ids: number[], items: Array<[string, number]>) => ({ orderId: ORDER, buffetId: BUFFET, lines: items.map(([productId, quantity], i) => ({ id: uuid(ids[i]!), productId, quantity, modifierIds: [], note: "", seat: 0 })) });

    it("charges each person at their tier and never sends the buffet's own lines to a station", async () => {
        await people();
        expect(db.lines.get(uuid(300))).toMatchObject({ unitPrice: 1995, quantity: 2, status: "set" });
        expect(totalOf([...db.lines.values()])).toBe(2 * 1995 + 995);
        expect(await orders.fireLines(ORDER, null, ana)).toEqual([]);
    });

    it("takes rounds at no charge within the dishes per person, fires them, and stops at the last round", async () => {
        await people();
        // 3 people x 3 dishes: 10 is one too many.
        await expect(orders.addBuffetRound(round([400, 401], [[NIGIRI, 6], [MAKI, 4]]), ana)).rejects.toMatchObject({ key: "buffet.refused.limit", values: { count: 9 } });
        const fired = await orders.addBuffetRound(round([400, 401], [[NIGIRI, 5], [MAKI, 4]]), ana);
        expect(fired.sort()).toEqual([uuid(400), uuid(401)].sort());
        expect(db.lines.get(uuid(401))).toMatchObject({ unitPrice: 0, round: 1, station: "sushi", setOf: uuid(300), status: "sent" });
        // A replay of the same round adds nothing.
        expect(await orders.addBuffetRound(round([400, 401], [[NIGIRI, 5], [MAKI, 4]]), ana)).toEqual([]);
        await orders.addBuffetRound(round([402], [[NIGIRI, 1]]), ana);
        expect(db.lines.get(uuid(402))).toMatchObject({ round: 2 });
        await expect(orders.addBuffetRound(round([403], [[NIGIRI, 1]]), ana)).rejects.toMatchObject({ key: "buffet.refused.rounds" });
        expect(totalOf([...db.lines.values()])).toBe(2 * 1995 + 995);
    });

    it("refuses a dish outside the buffet by name, and a round before the buffet is on the check", async () => {
        await expect(orders.addBuffetRound(round([410], [[NIGIRI, 1]]), ana)).rejects.toMatchObject({ key: "buffet.notOnCheck" });
        await people();
        await expect(orders.addBuffetRound(round([411], [[BURGER, 1]]), ana)).rejects.toMatchObject({ key: "buffet.refused.item", values: { name: "Burger" } });
    });

    it("refuses a round once the time is up", async () => {
        vi.useFakeTimers({ toFake: ["Date"] });
        vi.setSystemTime(new Date("2026-12-05T12:00:00Z"));
        await people();
        vi.setSystemTime(new Date("2026-12-05T13:31:00Z"));
        await expect(orders.addBuffetRound(round([420], [[NIGIRI, 1]]), ana)).rejects.toMatchObject({ key: "buffet.refused.time" });
    });

    it("charges leftovers per piece, served at once, once on a replay", async () => {
        await people();
        const waste = { orderId: ORDER, buffetId: BUFFET, id: uuid(500), pieces: 4 };
        await orders.addBuffetWaste(waste, (name) => `Leftovers - ${name}`, ana);
        await orders.addBuffetWaste(waste, (name) => `Leftovers - ${name}`, ana);
        expect(db.lines.get(uuid(500))).toMatchObject({ name: "Leftovers - Sushi buffet", unitPrice: 150, quantity: 4, status: "served", productId: null });
        expect([...db.lines.values()].filter((r) => r.id === uuid(500))).toHaveLength(1);
    });
});
