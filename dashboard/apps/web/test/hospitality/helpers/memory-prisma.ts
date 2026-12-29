/**
 * A small in-memory stand-in for the Prisma client, for menu tools whose
 * queries are plain filters: equality, `in`, `notIn`, `has`, `gt`, `not`
 * (DbNull) and `OR`. Each model is a named table in `store.tables`; a
 * transaction runs its work on the same client. Not a database: no relations,
 * no ordering, no isolation.
 */

import { vi } from "vitest";

export type Row = Record<string, unknown> & { id?: string };

export interface MemoryStore {
    tables: Record<string, Row[]>;
    seq: number;
}

/** The model names as the client spells them, and the table each reads, with a new row's defaults. */
const MODELS: Record<string, { table: string; defaults?: () => Row }> = {
    hospitalityVenue: { table: "venue" },
    hospitalityArea: { table: "area" },
    hospitalityCategory: { table: "category", defaults: () => ({ modifierSets: [] }) },
    hospitalityModifierSet: { table: "set" },
    hospitalityProduct: {
        table: "product",
        defaults: () => ({ updatedAt: new Date(), areaId: null, setMenu: null, buffet: null, upsellId: null, modifierSets: [] })
    },
    hospitalityPriceOverride: { table: "override" },
    hospitalityAreaOverride: { table: "areaOverride" },
    hospitalityRecipe: { table: "recipe" },
    hospitalityStockHold: { table: "hold" },
    hospitalityStockItem: { table: "stock" },
    hospitalityPromotion: { table: "promotion" },
    hospitalitySupplier: { table: "supplier" },
    hospitalityStockLevel: { table: "level" },
    hospitalityImportKey: { table: "importKey" },
    hospitalityRouting: { table: "routing" },
    hospitalityPurchaseOrder: { table: "purchase" },
    hospitalityPurchaseLine: { table: "purchaseLine" },
    hospitalityStockCount: { table: "count" },
    hospitalityStockCountLine: { table: "countLine" },
    hospitalityOrder: { table: "order" },
    hospitalityLoyaltyProgram: { table: "program" },
    hospitalityStation: { table: "station" },
    receiptPrinter: { table: "printer" },
    hospitalityImportMapping: { table: "mapping" },
    hospitalityOrderLine: { table: "line" },
    hospitalityCatalogChange: { table: "change", defaults: () => ({ at: new Date() }) }
};

export function memoryPrisma(store: MemoryStore) {
    const DbNull = { dbNull: true };
    class KnownError extends Error {
        constructor(readonly code: string) {
            super(code);
        }
    }
    const matches = (row: Row, where: Record<string, unknown> = {}): boolean =>
        Object.entries(where).every(([field, cond]) => {
            if (field === "OR") return (cond as Record<string, unknown>[]).some((w) => matches(row, w));
            const value = row[field];
            if (cond !== null && typeof cond === "object" && !Array.isArray(cond) && cond !== DbNull) {
                const c = cond as Record<string, unknown>;
                if ("in" in c) return (c.in as unknown[]).includes(value);
                if ("notIn" in c) return !(c.notIn as unknown[]).includes(value);
                if ("has" in c) return Array.isArray(value) && value.includes(c.has);
                if ("gt" in c) return value instanceof Date && value > (c.gt as Date);
                if ("not" in c) return c.not === DbNull ? value !== null && value !== undefined : value !== c.not;
                // A compound unique key ({ venueId_productId: { venueId, productId } }).
                return matches(row, c);
            }
            return (value ?? null) === cond;
        });
    const clean = (data: Row) => Object.fromEntries(Object.entries(data).map(([k, v]) => [k, v === DbNull ? null : v]));
    const model = (name: string, defaults: () => Row = () => ({})) => {
        const rows = () => (store.tables[name] ??= []);
        return {
            findMany: vi.fn(async ({ where }: { where?: Record<string, unknown> } = {}) => rows().filter((r) => matches(r, where)).map((r) => ({ ...r }))),
            findFirst: vi.fn(async ({ where }: { where?: Record<string, unknown> } = {}) => rows().find((r) => matches(r, where)) ?? null),
            findUnique: vi.fn(async ({ where }: { where: Record<string, unknown> }) => rows().find((r) => matches(r, where)) ?? null),
            count: vi.fn(async ({ where }: { where?: Record<string, unknown> } = {}) => rows().filter((r) => matches(r, where)).length),
            create: vi.fn(async ({ data }: { data: Row }) => {
                if (data.revertsId && rows().some((r) => r.revertsId === data.revertsId)) throw new KnownError("P2002");
                const row = { id: `00000000-0000-4000-8000-${String(++store.seq).padStart(12, "0")}`, ...defaults(), ...clean(data) };
                rows().push(row);
                return { ...row };
            }),
            update: vi.fn(async ({ where, data }: { where: Record<string, unknown>; data: Row }) => {
                const row = rows().find((r) => matches(r, where))!;
                Object.assign(row, clean(data));
                return { ...row };
            }),
            updateMany: vi.fn(async ({ where, data }: { where: Record<string, unknown>; data: Row }) => {
                const hit = rows().filter((r) => matches(r, where));
                for (const r of hit) Object.assign(r, clean(data));
                return { count: hit.length };
            }),
            delete: vi.fn(async ({ where }: { where: Record<string, unknown> }) => {
                const row = rows().find((r) => matches(r, where));
                store.tables[name] = rows().filter((r) => r !== row);
                return row;
            }),
            deleteMany: vi.fn(async ({ where }: { where: Record<string, unknown> }) => {
                const before = rows().length;
                store.tables[name] = rows().filter((r) => !matches(r, where));
                return { count: before - store.tables[name]!.length };
            }),
            upsert: vi.fn(async ({ where, create, update }: { where: Record<string, unknown>; create: Row; update: Row }) => {
                const row = rows().find((r) => matches(r, where));
                if (row) Object.assign(row, clean(update));
                else rows().push(clean(create));
            })
        };
    };
    const client: Record<string, unknown> = {};
    for (const [name, spec] of Object.entries(MODELS)) client[name] = model(spec.table, spec.defaults);
    client.$transaction = vi.fn(async (work: (tx: unknown) => Promise<unknown>) => work(client));
    return { prisma: client, Prisma: { DbNull, PrismaClientKnownRequestError: KnownError } };
}
