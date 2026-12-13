/**
 * A small in-memory stand-in for the Prisma client, for flow tests that need
 * rows to persist across several entry points and a transaction that really
 * rolls back. Only the operations the flows under test use are implemented;
 * `where` understands equality, null, `in`, `not`, `gt`/`gte`/`lt` and nested
 * `OR`, which is all those flows ask of it.
 *
 * `$transaction(fn)` snapshots every table, runs `fn` against the same client,
 * and restores the snapshot if it throws - so a test can assert that a failure
 * halfway leaves nothing behind. `failOn` makes one operation throw, to force
 * exactly that failure.
 */

type Row = Record<string, unknown>;
type Where = Record<string, unknown>;

function matches(row: Row, where: Where | undefined): boolean {
    if (!where) return true;
    return Object.entries(where).every(([key, expected]) => {
        if (expected === undefined) return true;
        if (key === "OR") return (expected as Where[]).some((one) => matches(row, one));
        if (key === "AND") return (expected as Where[]).every((one) => matches(row, one));
        const actual = row[key];
        if (expected === null) return actual === null || actual === undefined;
        if (expected instanceof Date) return actual instanceof Date && actual.getTime() === expected.getTime();
        if (typeof expected === "object" && !Array.isArray(expected)) {
            const ops = expected as Record<string, unknown>;
            if ("in" in ops) return (ops.in as unknown[]).includes(actual);
            if ("not" in ops) return actual !== ops.not;
            if ("gt" in ops) return actual instanceof Date && actual.getTime() > (ops.gt as Date).getTime();
            if ("gte" in ops) return actual instanceof Date && actual.getTime() >= (ops.gte as Date).getTime();
            if ("lt" in ops) return actual instanceof Date && actual.getTime() < (ops.lt as Date).getTime();
            // A compound unique key (`orgId_userId: { orgId, userId }`).
            return matches(row, ops);
        }
        return actual === expected;
    });
}

/** A to-one relation: the field, the model it points at, and the foreign key. */
export type Relations = Record<string, Record<string, readonly [model: string, foreignKey: string]>>;

function pickRow(
    row: Row,
    select: Record<string, unknown> | undefined,
    resolve?: (field: string, nested: Record<string, unknown>) => Row | null | undefined
): Row {
    if (!select) return { ...row };
    const out: Row = {};
    for (const [key, value] of Object.entries(select)) {
        const nested = typeof value === "object" && value !== null ? (value as { select?: Record<string, unknown> }).select : undefined;
        const related = nested && resolve ? resolve(key, nested) : undefined;
        if (related !== undefined) out[key] = related;
    }
    // An unset nullable column reads back as null, as it does from Postgres.
    for (const key of Object.keys(select)) if (!(key in out)) out[key] = key in row ? row[key] : null;
    return out;
}

let counter = 0;
const nextId = () => `00000000-0000-4000-8000-${String(++counter).padStart(12, "0")}`;

export interface MemoryDb {
    readonly tables: Record<string, Row[]>;
    /** `model.operation` that throws the next time it runs, once. */
    failOn: string | null;
    readonly client: Record<string, unknown>;
    reset(): void;
}

export function memoryDb(models: readonly string[], relations: Relations = {}): MemoryDb {
    const tables: Record<string, Row[]> = Object.fromEntries(models.map((model) => [model, []]));
    const db: MemoryDb = {
        tables,
        failOn: null,
        client: {},
        reset() {
            for (const model of models) tables[model] = [];
            db.failOn = null;
        }
    };
    const guard = (name: string) => {
        if (db.failOn === name) {
            db.failOn = null;
            throw new Error(`forced failure at ${name}`);
        }
    };
    const delegate = (model: string) => {
        const rows = () => tables[model]!;
        const pick = (row: Row, select: Record<string, unknown> | undefined) =>
            pickRow(row, select, (field, nested) => {
                const relation = relations[model]?.[field];
                if (!relation) return undefined;
                const target = tables[relation[0]]!.find((one) => one.id === row[relation[1]]);
                return target ? pickRow(target, nested) : null;
            });
        const create = (data: Row): Row => {
            const row = { id: nextId(), createdAt: new Date(), ...data };
            rows().push(row);
            return row;
        };
        return {
            findUnique: async ({ where, select }: { where: Where; select?: Row }) => {
                const row = rows().find((one) => matches(one, where));
                return row ? pick(row, select) : null;
            },
            findFirst: async ({ where, select }: { where?: Where; select?: Row }) => {
                const row = rows().find((one) => matches(one, where));
                return row ? pick(row, select) : null;
            },
            findMany: async ({ where, select }: { where?: Where; select?: Row } = {}) =>
                rows()
                    .filter((one) => matches(one, where))
                    .map((one) => pick(one, select)),
            count: async ({ where }: { where?: Where } = {}) => rows().filter((one) => matches(one, where)).length,
            create: async ({ data, select }: { data: Row; select?: Row }) => {
                guard(`${model}.create`);
                return pick(create(data), select);
            },
            createMany: async ({ data }: { data: Row[] }) => {
                guard(`${model}.createMany`);
                for (const one of data) create(one);
                return { count: data.length };
            },
            update: async ({ where, data, select }: { where: Where; data: Row; select?: Row }) => {
                guard(`${model}.update`);
                const row = rows().find((one) => matches(one, where));
                if (!row) throw new Error(`${model}.update: no row`);
                Object.assign(row, data);
                return pick(row, select);
            },
            updateMany: async ({ where, data }: { where: Where; data: Row }) => {
                guard(`${model}.updateMany`);
                const hit = rows().filter((one) => matches(one, where));
                for (const row of hit) Object.assign(row, data);
                return { count: hit.length };
            },
            upsert: async ({ where, create: created, update, select }: { where: Where; create: Row; update: Row; select?: Row }) => {
                guard(`${model}.upsert`);
                const row = rows().find((one) => matches(one, where));
                if (row) {
                    Object.assign(row, update);
                    return pick(row, select);
                }
                return pick(create(created), select);
            },
            delete: async ({ where }: { where: Where }) => {
                guard(`${model}.delete`);
                const at = rows().findIndex((one) => matches(one, where));
                if (at < 0) throw new Error(`${model}.delete: no row`);
                return rows().splice(at, 1)[0];
            },
            deleteMany: async ({ where }: { where?: Where } = {}) => {
                guard(`${model}.deleteMany`);
                const keep = rows().filter((one) => !matches(one, where));
                const count = rows().length - keep.length;
                tables[model] = keep;
                return { count };
            }
        };
    };
    const client: Record<string, unknown> = Object.fromEntries(models.map((model) => [model, delegate(model)]));
    client.$transaction = async (work: unknown) => {
        if (Array.isArray(work)) return Promise.all(work);
        const snapshot = Object.fromEntries(Object.entries(tables).map(([model, rows]) => [model, rows.map((row) => ({ ...row }))]));
        try {
            return await (work as (tx: unknown) => Promise<unknown>)(client);
        } catch (caught) {
            for (const [model, rows] of Object.entries(snapshot)) tables[model] = rows;
            throw caught;
        }
    };
    Object.assign(db.client, client);
    return db;
}
