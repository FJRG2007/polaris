/**
 * Stock against a small in-memory database: a sent line takes its recipe (and
 * an item sold as it is takes one) once, at its own venue only; a remake takes
 * again as waste; a closed check takes what was never sent and nothing voided
 * or already taken; the managers hear once per crossing of the threshold; a
 * dish the stock cannot make is sold out where the venue asked for it and put
 * back when a delivery arrives; a count applies its variance once; a delivery
 * adds stock, moves the cost to the weighted average and is recorded once.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

type Row = Record<string, unknown>;

const V1 = "0196f1d2-0000-7000-8000-00000000aa01";
const V2 = "0196f1d2-0000-7000-8000-00000000aa02";

const state = vi.hoisted(() => {
    const tables: Record<string, Row[]> = {};
    const told = [] as Row[];
    const published = [] as Row[];
    let seq = 0;
    const id = () => `00000000-0000-7000-8000-${String(++seq).padStart(12, "0")}`;

    function test(value: unknown, cond: unknown): boolean {
        if (cond === null) return value === null || value === undefined;
        if (cond instanceof Date) return value instanceof Date && value.getTime() === cond.getTime();
        if (typeof cond === "object" && cond !== null) {
            const c = cond as Record<string, unknown>;
            if ("in" in c) return (c.in as unknown[]).includes(value);
            if ("notIn" in c) return !(c.notIn as unknown[]).includes(value);
            if ("not" in c) return !test(value, c.not);
            if ("gte" in c || "lt" in c) return (c.gte === undefined || (value as Date) >= (c.gte as Date)) && (c.lt === undefined || (value as Date) < (c.lt as Date));
            if ("gt" in c) return (value as Date) > (c.gt as Date);
            if ("contains" in c) return String(value).toLowerCase().includes(String(c.contains).toLowerCase());
        }
        return value === cond;
    }
    function matches(row: Row, where: Row | undefined): boolean {
        if (!where) return true;
        return Object.entries(where).every(([key, cond]) => {
            if (cond === undefined) return true;
            if (key === "OR") return (cond as Row[]).some((w) => matches(row, w));
            if (key === "venueId_itemId" || key === "venueId_productId" || key === "countId_itemId") return matches(row, cond as Row);
            return test(row[key], cond);
        });
    }
    function model(name: string, defaults: () => Row = () => ({})) {
        const rows = () => (tables[name] ??= []);
        const pick = (row: Row, select?: Record<string, unknown>) => (select ? Object.fromEntries(Object.keys(select).map((k) => [k, row[k]])) : { ...row });
        return {
            findMany: vi.fn(async (args: { where?: Row; select?: Record<string, unknown>; take?: number } = {}) => rows().filter((r) => matches(r, args.where)).slice(0, args.take ?? Infinity).map((r) => pick(r, args.select))),
            findFirst: vi.fn(async (args: { where?: Row; select?: Record<string, unknown> } = {}) => {
                const row = rows().find((r) => matches(r, args.where));
                return row ? pick(row, args.select) : null;
            }),
            findUnique: vi.fn(async (args: { where: Row; select?: Record<string, unknown> }) => {
                const row = rows().find((r) => matches(r, args.where));
                return row ? pick(row, args.select) : null;
            }),
            findUniqueOrThrow: vi.fn(async (args: { where: Row; include?: Row }) => {
                const row = rows().find((r) => matches(r, args.where));
                if (!row) throw new Error(`${name} not found`);
                if (args.include?.lines) return { ...row, lines: (tables.hospitalityPurchaseLine ?? []).filter((l) => l.purchaseOrderId === row.id) };
                return { ...row };
            }),
            create: vi.fn(async ({ data }: { data: Row }) => {
                const row = { id: id(), ...defaults(), ...data };
                rows().push(row);
                return row;
            }),
            createMany: vi.fn(async ({ data, skipDuplicates }: { data: Row[]; skipDuplicates?: boolean }) => {
                let count = 0;
                for (const d of data) {
                    if (skipDuplicates && d.id && rows().some((r) => r.id === d.id)) continue;
                    rows().push({ id: id(), ...defaults(), ...d });
                    count += 1;
                }
                return { count };
            }),
            update: vi.fn(async ({ where, data }: { where: Row; data: Row }) => {
                const row = rows().find((r) => matches(r, where));
                if (!row) throw new Error(`${name} not found`);
                for (const [k, v] of Object.entries(data)) row[k] = v && typeof v === "object" && "increment" in (v as Row) ? (row[k] as number) + ((v as Row).increment as number) : v;
                return row;
            }),
            updateMany: vi.fn(async ({ where, data }: { where: Row; data: Row }) => {
                const hit = rows().filter((r) => matches(r, where));
                for (const row of hit) for (const [k, v] of Object.entries(data)) row[k] = v && typeof v === "object" && "increment" in (v as Row) ? (row[k] as number) + ((v as Row).increment as number) : v;
                return { count: hit.length };
            }),
            upsert: vi.fn(async ({ where, create, update }: { where: Row; create: Row; update: Row }) => {
                const row = rows().find((r) => matches(r, where));
                if (row) return Object.assign(row, update);
                const made = { ...defaults(), ...create };
                rows().push(made);
                return made;
            }),
            deleteMany: vi.fn(async ({ where }: { where: Row }) => {
                const keep = rows().filter((r) => !matches(r, where));
                const count = rows().length - keep.length;
                tables[name] = keep;
                return { count };
            }),
            aggregate: vi.fn(async ({ where }: { where: Row }) => ({ _sum: { onHand: rows().filter((r) => matches(r, where)).reduce((s, r) => s + (r.onHand as number), 0), value: rows().filter((r) => matches(r, where)).reduce((s, r) => s + ((r.value as number) ?? 0), 0) } }))
        };
    }
    const client: Row = {
        $executeRaw: vi.fn(async () => 0),
        hospitalityOrderLine: model("hospitalityOrderLine"),
        hospitalityRecipe: model("hospitalityRecipe", () => ({ optionId: "" })),
        hospitalityStockItem: model("hospitalityStockItem", () => ({ productId: null, archivedAt: null, supplierId: null, sku: null, barcode: null, category: "" })),
        hospitalityStockLevel: model("hospitalityStockLevel", () => ({ onHand: 0, low: null, par: null, lowSince: null })),
        hospitalityStockMovement: model("hospitalityStockMovement"),
        hospitalityStockHold: model("hospitalityStockHold"),
        hospitalityPriceOverride: model("hospitalityPriceOverride", () => ({ price: null, available: true })),
        hospitalityProduct: model("hospitalityProduct", () => ({ modifiers: [] })),
        hospitalityVenue: model("hospitalityVenue", () => ({ stockAutoSoldOut: false, currency: "EUR", pricesIncludeTax: true, name: "Bar" })),
        hospitalityStockCount: model("hospitalityStockCount", () => ({ status: "open", category: "", byName: "", createdAt: new Date(), appliedAt: null })),
        hospitalityStockCountLine: model("hospitalityStockCountLine", () => ({ counted: null, expected: null, value: 0 })),
        hospitalityPurchaseOrder: model("hospitalityPurchaseOrder"),
        hospitalityPurchaseLine: model("hospitalityPurchaseLine", () => ({ received: 0 })),
        hospitalityAuditEvent: model("hospitalityAuditEvent")
    };
    client.$transaction = vi.fn(async (run: (tx: unknown) => Promise<unknown>) => run(client));
    return { tables, client, told, published, reset: () => { for (const k of Object.keys(tables)) delete tables[k]; told.length = 0; published.length = 0; seq = 0; } };
});

vi.mock("@polaris/db", () => ({ prisma: state.client, Prisma: {} }));
vi.mock("@polaris-app/hospitality/src/lib/manager-alerts", () => ({ tellStockLow: vi.fn(async (alert: Row) => void state.told.push(alert)) }));
vi.mock("@polaris-app/hospitality/src/lib/events", () => ({ productAvailability: vi.fn() }));
vi.mock("@polaris-app/hospitality/src/lib/live", () => ({ publishHospitalityChange: vi.fn((change: Row) => void state.published.push(change)) }));

const stock = await import("@polaris-app/hospitality/src/lib/stock");
const purchasing = await import("@polaris-app/hospitality/src/lib/purchasing");

const actor = { id: "u1", name: "Ana" };
const t = state.tables;
const level = (venueId: string, itemId: string) => (t.hospitalityStockLevel ?? []).find((l) => l.venueId === venueId && l.itemId === itemId);
const moves = () => t.hospitalityStockMovement ?? [];

function seed() {
    state.reset();
    t.hospitalityVenue = [
        { id: V1, name: "Bar Sol", currency: "EUR", pricesIncludeTax: true, stockAutoSoldOut: true },
        { id: V2, name: "Bar Luna", currency: "EUR", pricesIncludeTax: true, stockAutoSoldOut: false }
    ];
    t.hospitalityStockItem = [
        { id: "bun", name: "Bun", unit: "unit", cost: 25, productId: null, archivedAt: null },
        { id: "beef", name: "Beef", unit: "kg", cost: 1200, productId: null, archivedAt: null },
        { id: "cheddar", name: "Cheddar", unit: "kg", cost: 1500, productId: null, archivedAt: null },
        { id: "bottle", name: "Beer bottle", unit: "unit", cost: 55, productId: "beer", archivedAt: null }
    ];
    t.hospitalityRecipe = [
        { productId: "burger", optionId: "", itemId: "bun", quantity: 1 },
        { productId: "burger", optionId: "", itemId: "beef", quantity: 180 },
        { productId: "burger", optionId: "cheese", itemId: "cheddar", quantity: 20 }
    ];
    t.hospitalityProduct = [
        { id: "burger", modifiers: [{ id: "g", name: "Extras", min: 0, max: 2, options: [{ id: "cheese", name: "Cheese", price: 100 }] }] },
        { id: "beer", modifiers: [] }
    ];
    t.hospitalityStockLevel = [
        { venueId: V1, itemId: "bun", onHand: 10, low: 5, par: 40, lowSince: null },
        { venueId: V1, itemId: "beef", onHand: 2000, low: null, par: null, lowSince: null },
        { venueId: V1, itemId: "cheddar", onHand: 500, low: null, par: null, lowSince: null },
        { venueId: V1, itemId: "bottle", onHand: 4, low: 2, par: 24, lowSince: null },
        { venueId: V2, itemId: "bun", onHand: 50, low: 5, par: null, lowSince: null },
        { venueId: V2, itemId: "bottle", onHand: 30, low: 2, par: null, lowSince: null }
    ];
    t.hospitalityOrderLine = [
        { id: "l1", orderId: "o1", productId: "burger", quantity: 2, modifiers: [{ name: "Cheese", price: 100 }], status: "sent", stockAt: null },
        { id: "l2", orderId: "o1", productId: "beer", quantity: 1, modifiers: [], status: "sent", stockAt: null }
    ];
}

describe("hospitality stock taken by sales", () => {
    beforeEach(seed);

    it("a sent line takes its recipe, its option's and one bottle, at its own venue only", async () => {
        await stock.takeStock(V1, { lineIds: ["l1", "l2"] }, actor);
        expect(moves().map((m) => [m.itemId, m.kind, m.quantity, m.value, m.venueId])).toEqual([
            ["bun", "sale", -2, -50, V1],
            ["beef", "sale", -360, -432, V1],
            ["cheddar", "sale", -40, -60, V1],
            ["bottle", "sale", -1, -55, V1]
        ]);
        expect(level(V1, "bun")!.onHand).toBe(8);
        expect(level(V1, "beef")!.onHand).toBe(1640);
        expect(level(V1, "bottle")!.onHand).toBe(3);
        // The other venue's stock is its own.
        expect(level(V2, "bun")!.onHand).toBe(50);
        expect(level(V2, "bottle")!.onHand).toBe(30);
        expect(t.hospitalityOrderLine!.every((l) => l.stockAt instanceof Date)).toBe(true);
    });

    it("takes a line once, however often it is sent or its check closes", async () => {
        await stock.takeStock(V1, { lineIds: ["l1", "l2"] }, actor);
        await stock.takeStock(V1, { lineIds: ["l1", "l2"] }, actor);
        await stock.takeStock(V1, { orderId: "o1" }, actor);
        expect(moves()).toHaveLength(4);
        expect(level(V1, "bun")!.onHand).toBe(8);
    });

    it("a closed check takes what was never sent, and nothing voided", async () => {
        t.hospitalityOrderLine!.push(
            { id: "l3", orderId: "o2", productId: "beer", quantity: 2, modifiers: [], status: "pending", stockAt: null },
            { id: "l4", orderId: "o2", productId: "beer", quantity: 5, modifiers: [], status: "void", stockAt: null },
            { id: "l5", orderId: "o2", productId: "beer", quantity: 1, modifiers: [], status: "sent", stockAt: new Date() }
        );
        await stock.takeStock(V1, { orderId: "o2" }, actor);
        expect(moves().map((m) => [m.lineId, m.quantity])).toEqual([["l3", -2]]);
    });

    it("a remake takes again, recorded as waste with its reason", async () => {
        t.hospitalityOrderLine!.push({ id: "r1", orderId: "o1", productId: "burger", quantity: 1, modifiers: [], status: "sent", stockAt: null, remakeOf: "l1" });
        await stock.takeStock(V1, { lineIds: ["r1"] }, actor, "waste", "Sent back");
        expect(moves().map((m) => [m.itemId, m.kind, m.reason])).toEqual([["bun", "waste", "Sent back"], ["beef", "waste", "Sent back"]]);
    });

    it("never fails the sale it follows", async () => {
        const broken = state.client.hospitalityOrderLine as { findMany: ReturnType<typeof vi.fn> };
        broken.findMany.mockRejectedValueOnce(new Error("database restarting"));
        const quiet = vi.spyOn(console, "error").mockImplementation(() => undefined);
        await expect(stock.takeStock(V1, { lineIds: ["l1"] }, actor)).resolves.toBeUndefined();
        quiet.mockRestore();
        expect(moves()).toHaveLength(0);
    });
});

describe("hospitality low stock and sold out by stock", () => {
    beforeEach(seed);

    it("tells the managers once per crossing, not on every sale under the threshold", async () => {
        // 4 bottles, threshold 2: the second sale reaches it.
        for (const n of [1, 2, 3]) {
            t.hospitalityOrderLine!.push({ id: `b${n}`, orderId: "o3", productId: "beer", quantity: 1, modifiers: [], status: "sent", stockAt: null });
            await stock.takeStock(V1, { lineIds: [`b${n}`] }, actor);
        }
        expect(state.told).toHaveLength(1);
        expect(state.told[0]).toMatchObject({ venueId: V1, itemId: "bottle", name: "Beer bottle", unit: "unit", onHand: 2, low: 2 });
        expect(level(V1, "bottle")!.lowSince).toBeInstanceOf(Date);
        // A delivery puts it above: the next crossing rings again.
        await stock.recordMovement({ id: "0196f1d2-0000-7000-8000-00000000ee01", venueId: V1, itemId: "bottle", kind: "purchase", quantity: 24, reason: "", unitCost: null }, actor);
        expect(level(V1, "bottle")!.lowSince).toBeNull();
        t.hospitalityOrderLine!.push({ id: "b9", orderId: "o3", productId: "beer", quantity: 24, modifiers: [], status: "sent", stockAt: null });
        await stock.takeStock(V1, { lineIds: ["b9"] }, actor);
        expect(state.told).toHaveLength(2);
    });

    it("sells out a dish its venue's stock cannot make, and puts it back when stock arrives", async () => {
        t.hospitalityOrderLine!.push({ id: "b1", orderId: "o3", productId: "beer", quantity: 4, modifiers: [], status: "sent", stockAt: null });
        await stock.takeStock(V1, { lineIds: ["b1"] }, actor);
        expect(t.hospitalityStockHold).toEqual([expect.objectContaining({ venueId: V1, productId: "beer" })]);
        expect(t.hospitalityPriceOverride).toEqual([expect.objectContaining({ venueId: V1, productId: "beer", available: false })]);
        expect(state.published).toContainEqual(expect.objectContaining({ venueId: V1, topic: "menu" }));
        await stock.recordMovement({ id: "0196f1d2-0000-7000-8000-00000000ee02", venueId: V1, itemId: "bottle", kind: "purchase", quantity: 12, reason: "", unitCost: null }, actor);
        expect(t.hospitalityStockHold).toEqual([]);
        expect(t.hospitalityPriceOverride).toEqual([expect.objectContaining({ venueId: V1, productId: "beer", available: true })]);
    });

    it("leaves the dishes alone where the venue did not ask for it, and never lifts one a person sold out", async () => {
        t.hospitalityOrderLine!.push({ id: "b1", orderId: "o4", productId: "beer", quantity: 30, modifiers: [], status: "sent", stockAt: null });
        await stock.takeStock(V2, { lineIds: ["b1"] }, actor);
        expect(level(V2, "bottle")!.onHand).toBe(0);
        expect(t.hospitalityStockHold ?? []).toEqual([]);
        t.hospitalityPriceOverride = [{ venueId: V1, productId: "beer", available: false, price: null }];
        await stock.recordMovement({ id: "0196f1d2-0000-7000-8000-00000000ee03", venueId: V1, itemId: "bottle", kind: "purchase", quantity: 12, reason: "", unitCost: null }, actor);
        expect(t.hospitalityPriceOverride[0]!.available).toBe(false);
    });

    it("records waste and adjustments once, and a delivery outside an order moves the cost", async () => {
        const waste = { id: "0196f1d2-0000-7000-8000-00000000ee04", venueId: V1, itemId: "beef", kind: "waste" as const, quantity: 200, reason: "Expired", unitCost: null };
        await stock.recordMovement(waste, actor);
        await stock.recordMovement(waste, actor);
        expect(moves().filter((m) => m.kind === "waste").map((m) => [m.quantity, m.value, m.reason])).toEqual([[-200, -240, "Expired"]]);
        // 1.8 kg on hand at 12.00 everywhere, 2 kg arrive at 15.00: 13.58 a kilo.
        await stock.recordMovement({ id: "0196f1d2-0000-7000-8000-00000000ee05", venueId: V1, itemId: "beef", kind: "purchase", quantity: 2000, reason: "", unitCost: 1500 }, actor);
        expect(t.hospitalityStockItem!.find((i) => i.id === "beef")!.cost).toBe(1358);
        expect(level(V1, "beef")!.onHand).toBe(3800);
    });
});

describe("hospitality stock counts", () => {
    beforeEach(seed);

    it("applies what was counted as count movements once, leaving uncounted items as they were", async () => {
        const COUNT = "0196f1d2-0000-7000-8000-00000000cc01";
        await stock.startCount({ id: COUNT, venueId: V1, category: "" }, actor);
        expect(t.hospitalityStockCountLine).toHaveLength(4);
        await stock.setCounted({ id: COUNT, itemId: "bun", counted: 7 });
        await stock.setCounted({ id: COUNT, itemId: "beef", counted: 2100 });
        const sheet = await stock.readCount({ id: COUNT, q: "", pending: false, take: 100 });
        expect(sheet.count.counted).toBe(2);
        // 3 buns missing (-0.75), 100 g of beef over (+1.20).
        expect(sheet.count.value).toBe(45);
        const applied = await stock.applyCount(COUNT, actor);
        expect(applied.value).toBe(45);
        expect(moves().map((m) => [m.itemId, m.kind, m.quantity, m.value])).toEqual([["bun", "count", -3, -75], ["beef", "count", 100, 120]]);
        expect(level(V1, "bun")!.onHand).toBe(7);
        expect(level(V1, "cheddar")!.onHand).toBe(500);
        expect(t.hospitalityStockCountLine!.find((l) => l.itemId === "bun")).toMatchObject({ expected: 10, value: -75 });
        await stock.applyCount(COUNT, actor);
        expect(moves()).toHaveLength(2);
        await expect(stock.setCounted({ id: COUNT, itemId: "bun", counted: 1 })).rejects.toMatchObject({ key: "stock.countClosed" });
    });

    it("counts against what was there when it was counted, not after what sold since", async () => {
        const COUNT = "0196f1d2-0000-7000-8000-00000000cc03";
        await stock.startCount({ id: COUNT, venueId: V1, category: "" }, actor);
        await stock.setCounted({ id: COUNT, itemId: "bun", counted: 10 });
        t.hospitalityStockCountLine!.find((l) => l.itemId === "bun")!.countedAt = new Date(Date.now() - 60_000);
        await stock.recordMovement({ id: "0196f1d2-0000-7000-8000-00000000ee09", venueId: V1, itemId: "bun", kind: "waste", quantity: 2, reason: "Burnt", unitCost: null }, actor);
        await stock.applyCount(COUNT, actor);
        expect(level(V1, "bun")!.onHand).toBe(8);
        expect(moves().filter((m) => m.kind === "count")).toEqual([]);
    });

    it("refuses a count with nothing to count", async () => {
        await expect(stock.startCount({ id: "0196f1d2-0000-7000-8000-00000000cc02", venueId: V1, category: "Cleaning" }, actor)).rejects.toMatchObject({ key: "stock.countEmpty" });
    });
});

describe("hospitality purchase orders", () => {
    const PO = "0196f1d2-0000-7000-8000-00000000dd01";
    const LINE = "0196f1d2-0000-7000-8000-00000000dd11";
    const LINE2 = "0196f1d2-0000-7000-8000-00000000dd12";
    beforeEach(() => {
        seed();
        t.hospitalityPurchaseOrder = [{ id: PO, venueId: V1, supplierId: "s1", number: 3, status: "sent", version: 1, sentAt: new Date(), note: "" }];
        t.hospitalityPurchaseLine = [
            { id: LINE, purchaseOrderId: PO, itemId: "beef", quantity: 2000, received: 0, unitCost: 1500 },
            { id: LINE2, purchaseOrderId: PO, itemId: "bun", quantity: 40, received: 0, unitCost: 30 }
        ];
    });

    it("receives in part, then in full, moving stock at the venue and the cost to the weighted average", async () => {
        const first = await purchasing.receivePurchase({ id: PO, deliveryId: "0196f1d2-0000-7000-8000-00000000de01", version: 1, lines: [{ lineId: LINE, quantity: 2000, unitCost: 1500 }, { lineId: LINE2, quantity: 0, unitCost: 30 }] }, actor);
        expect(first.status).toBe("partial");
        expect(level(V1, "beef")!.onHand).toBe(4000);
        // 2 kg at 12.00 and 2 kg at 15.00.
        expect(t.hospitalityStockItem!.find((i) => i.id === "beef")!.cost).toBe(1350);
        expect(moves().map((m) => [m.itemId, m.kind, m.quantity, m.value, m.purchaseOrderId])).toEqual([["beef", "purchase", 2000, 3000, PO]]);
        const second = await purchasing.receivePurchase({ id: PO, deliveryId: "0196f1d2-0000-7000-8000-00000000de02", version: 2, lines: [{ lineId: LINE2, quantity: 40, unitCost: 30 }] }, actor);
        expect(second.status).toBe("received");
        // 10 buns at 0.25 here and 50 at the other venue, 40 arrive at 0.30.
        expect(t.hospitalityStockItem!.find((i) => i.id === "bun")!.cost).toBe(27);
        expect(level(V2, "bun")!.onHand).toBe(50);
    });

    it("records a delivery once, however often it is sent", async () => {
        const delivery = { id: PO, deliveryId: "0196f1d2-0000-7000-8000-00000000de03", version: 1, lines: [{ lineId: LINE, quantity: 1000, unitCost: 1500 }] };
        await purchasing.receivePurchase(delivery, actor);
        await purchasing.receivePurchase(delivery, actor);
        expect(moves()).toHaveLength(1);
        expect(level(V1, "beef")!.onHand).toBe(3000);
    });

    it("refuses a received or canceled order and a stale screen", async () => {
        await expect(purchasing.receivePurchase({ id: PO, deliveryId: "0196f1d2-0000-7000-8000-00000000de04", version: 0, lines: [{ lineId: LINE, quantity: 1, unitCost: 1 }] }, actor)).rejects.toMatchObject({ key: "orders.changed" });
        t.hospitalityPurchaseOrder![0]!.status = "canceled";
        await expect(purchasing.receivePurchase({ id: PO, deliveryId: "0196f1d2-0000-7000-8000-00000000de05", version: 1, lines: [{ lineId: LINE, quantity: 1, unitCost: 1 }] }, actor)).rejects.toMatchObject({ key: "stock.purchaseClosed" });
        expect(moves()).toHaveLength(0);
    });
});
