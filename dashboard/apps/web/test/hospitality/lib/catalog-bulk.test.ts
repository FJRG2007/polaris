/**
 * One change to several products picked on the menu (owner, 2026-12-07): it
 * lands on every product in one transaction, on the menu's trail with what each
 * had before, and Undo puts back only what nobody edited since - once, however
 * many people press it. Sold out is the venue's, as the menu's own button is.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const A = "0196f1d2-0000-7000-8000-0000000000a1";
const B = "0196f1d2-0000-7000-8000-0000000000b1";
const TAPAS = "0196f1d2-0000-7000-8000-0000000000c1";
const DRINKS = "0196f1d2-0000-7000-8000-0000000000c2";
const VENUE = "0196f1d2-0000-7000-8000-0000000000d1";

class Refusal extends Error {
    constructor(readonly key: string) {
        super(key);
    }
}

interface Row {
    id: string;
    categoryId: string;
    taxClass: string | null;
    schedule: unknown;
    station?: string | null;
}

const db = vi.hoisted(() => ({
    products: new Map<string, { id: string; categoryId: string; taxClass: string | null; schedule: unknown; station?: string | null }>(),
    overrides: new Map<string, { venueId: string; productId: string; available: boolean }>(),
    trail: [] as Array<{ id: string; kind: string; payload: unknown; revertsId?: string }>,
    publish: vi.fn()
}));

vi.mock("@polaris/db", () => {
    class KnownError extends Error {
        constructor(readonly code: string) {
            super(code);
        }
    }
    const pick = (row: Row) => ({ ...row });
    const client = {
        hospitalityCategory: { findUnique: vi.fn(async ({ where }: { where: { id: string } }) => ([TAPAS, DRINKS].includes(where.id) ? { id: where.id } : null)) },
        hospitalityProduct: {
            findMany: vi.fn(async ({ where }: { where: { id: { in: string[] } } }) => where.id.in.flatMap((id) => (db.products.has(id) ? [pick(db.products.get(id)!)] : []))),
            updateMany: vi.fn(async ({ where, data }: { where: { id: string | { in: string[] } }; data: Partial<Row> }) => {
                const ids = typeof where.id === "string" ? [where.id] : where.id.in;
                for (const id of ids) {
                    const row = db.products.get(id)!;
                    db.products.set(id, { ...row, ...Object.fromEntries(Object.entries(data).map(([k, v]) => [k, v === "DbNull" ? null : v])) });
                }
                return { count: ids.length };
            })
        },
        hospitalityPriceOverride: {
            findMany: vi.fn(async ({ where }: { where: { venueId: string; productId: { in: string[] } } }) =>
                where.productId.in.flatMap((id) => {
                    const o = db.overrides.get(`${where.venueId}:${id}`);
                    return o ? [{ productId: id, available: o.available }] : [];
                })
            ),
            upsert: vi.fn(async ({ create, update }: { create: { venueId: string; productId: string; available: boolean }; update: { available: boolean } }) => {
                const key = `${create.venueId}:${create.productId}`;
                const row = db.overrides.get(key);
                db.overrides.set(key, row ? { ...row, ...update } : create);
            }),
            updateMany: vi.fn(async ({ where, data }: { where: { venueId: string; productId: string; available: boolean }; data: { available: boolean } }) => {
                const key = `${where.venueId}:${where.productId}`;
                const row = db.overrides.get(key);
                if (row && row.available === where.available) db.overrides.set(key, { ...row, ...data });
            })
        },
        hospitalityCatalogChange: {
            findUnique: vi.fn(async ({ where }: { where: { id?: string } }) => db.trail.find((c) => c.id === where.id) ?? null),
            create: vi.fn(async ({ data }: { data: { kind: string; payload: unknown; revertsId?: string } }) => {
                if (data.revertsId && db.trail.some((c) => c.revertsId === data.revertsId)) throw new KnownError("P2002");
                const row = { id: `change-${db.trail.length + 1}`, ...data };
                db.trail.push(JSON.parse(JSON.stringify(row)));
                return { id: row.id };
            })
        }
    };
    return {
        Prisma: { DbNull: "DbNull", PrismaClientKnownRequestError: KnownError },
        prisma: { ...client, $transaction: vi.fn(async (run: (tx: unknown) => Promise<unknown>) => run(client)) }
    };
});
vi.mock("@polaris-app/hospitality/src/lib/outcome", () => ({ HospitalityRefusal: Refusal }));
vi.mock("@polaris-app/hospitality/src/lib/live", () => ({ publishHospitalityChange: db.publish }));

const { applyBulkEdit, undoBulkEdit } = await import("@polaris-app/hospitality/src/lib/catalog-bulk");
const { bulkEditInput } = await import("@polaris-app/hospitality/src/model/schemas");

const actor = { id: "user-1", name: "Owner" };
const lunch = { days: [], from: 780, to: 960, channels: [], windows: [{ days: [], from: 780, to: 960 }] };

beforeEach(() => {
    db.products = new Map([
        [A, { id: A, categoryId: TAPAS, taxClass: "reduced", schedule: null, station: "bar" }],
        [B, { id: B, categoryId: TAPAS, taxClass: null, schedule: null, station: null }]
    ]);
    db.overrides = new Map();
    db.trail = [];
    db.publish.mockReset();
});

describe("a bulk edit of products picked on the menu", () => {
    it("moves every picked product and puts them back on Undo", async () => {
        const done = await applyBulkEdit({ ids: [A, B], categoryId: DRINKS }, actor);
        expect(done).toEqual({ changed: 2, changeId: "change-1" });
        expect([...db.products.values()].map((p) => p.categoryId)).toEqual([DRINKS, DRINKS]);
        expect(db.trail[0]).toMatchObject({ kind: "edit", payload: { set: { categoryId: DRINKS }, before: [{ id: A, categoryId: TAPAS }, { id: B, categoryId: TAPAS }] } });
        expect(db.publish).toHaveBeenCalled();
        await expect(undoBulkEdit("change-1", actor)).resolves.toEqual({ reverted: 2 });
        expect([...db.products.values()].map((p) => p.categoryId)).toEqual([TAPAS, TAPAS]);
    });

    it("keeps an edit made since when it is undone", async () => {
        await applyBulkEdit({ ids: [A, B], taxClass: "standard" }, actor);
        db.products.set(B, { ...db.products.get(B)!, taxClass: "zero" });
        await undoBulkEdit("change-1", actor);
        expect(db.products.get(A)!.taxClass).toBe("reduced");
        expect(db.products.get(B)!.taxClass).toBe("zero");
    });

    it("sets and clears selling hours on all of them", async () => {
        await applyBulkEdit({ ids: [A, B], schedule: lunch }, actor);
        expect(db.products.get(A)!.schedule).toEqual(lunch);
        await undoBulkEdit("change-1", actor);
        expect(db.products.get(A)!.schedule).toBeNull();
    });

    it("marks them sold out at the venue only, and back as they were on Undo", async () => {
        db.overrides.set(`${VENUE}:${A}`, { venueId: VENUE, productId: A, available: true });
        await applyBulkEdit({ ids: [A, B], available: false, venueId: VENUE }, actor);
        expect([...db.overrides.values()].map((o) => o.available)).toEqual([false, false]);
        await undoBulkEdit("change-1", actor);
        expect([...db.overrides.values()].map((o) => o.available)).toEqual([true, true]);
    });

    it("sends them to another station, back to their category's, and as they were on Undo", async () => {
        await applyBulkEdit({ ids: [A, B], station: "kitchen" }, actor);
        expect([...db.products.values()].map((p) => p.station)).toEqual(["kitchen", "kitchen"]);
        await undoBulkEdit("change-1", actor);
        expect([...db.products.values()].map((p) => p.station)).toEqual(["bar", null]);
        await applyBulkEdit({ ids: [A], station: null }, actor);
        expect(db.products.get(A)!.station).toBeNull();
    });

    it("is undone once, however many press Undo", async () => {
        await applyBulkEdit({ ids: [A], categoryId: DRINKS }, actor);
        await undoBulkEdit("change-1", actor);
        await expect(undoBulkEdit("change-1", actor)).rejects.toMatchObject({ key: "prices.undoDone" });
    });

    it("refuses a category that is gone and a product that is gone, writing nothing", async () => {
        await expect(applyBulkEdit({ ids: [A], categoryId: "0196f1d2-0000-7000-8000-0000000000ff" }, actor)).rejects.toMatchObject({ key: "bulkEdit.categoryGone" });
        await expect(applyBulkEdit({ ids: [A, "0196f1d2-0000-7000-8000-0000000000ee"], taxClass: "zero" }, actor)).rejects.toMatchObject({ key: "menu.productGone" });
        expect(db.trail).toHaveLength(0);
        expect(db.products.get(A)!.taxClass).toBe("reduced");
    });

    it("asks for at least one change, and a venue for sold out", () => {
        expect(bulkEditInput.safeParse({ ids: [A] }).success).toBe(false);
        expect(bulkEditInput.safeParse({ ids: [A], available: false }).success).toBe(false);
        expect(bulkEditInput.safeParse({ ids: [A], available: false, venueId: VENUE }).success).toBe(true);
        expect(bulkEditInput.safeParse({ ids: [], categoryId: TAPAS }).success).toBe(false);
        expect(bulkEditInput.safeParse({ ids: [A], station: null }).success).toBe(true);
    });
});
