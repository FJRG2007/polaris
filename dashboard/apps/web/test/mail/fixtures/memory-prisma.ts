/**
 * An in-memory stand-in for the Prisma client, for flow tests that run the real
 * mail code without a database.
 *
 * Every model is a table created on first use. Only the query shapes the mail
 * sync and the mail actions use are understood: equality, `in`/`notIn`,
 * comparisons, `not`, `AND`/`OR`/`NOT`, compound unique keys, `orderBy`,
 * `take`, and upsert's create-or-update. `select` is ignored - a caller gets
 * every column, which no code under test minds. What it cannot answer it says
 * so, rather than inventing a row.
 */

type Row = Record<string, unknown>;
type Where = Record<string, unknown>;

export interface MemoryPrisma {
    readonly tables: Map<string, Row[]>;
    readonly client: Record<string, unknown>;
    table(name: string): Row[];
}

function comparable(value: unknown): unknown {
    if (value === undefined) return null;
    if (value instanceof Date) return value.getTime();
    if (typeof value === "bigint") return Number(value);
    return value;
}

function same(left: unknown, right: unknown): boolean {
    return comparable(left) === comparable(right);
}

function isPlain(value: unknown): value is Record<string, unknown> {
    return (
        typeof value === "object" &&
        value !== null &&
        !Array.isArray(value) &&
        !(value instanceof Date) &&
        typeof value !== "bigint"
    );
}

const OPERATORS = new Set(["in", "notIn", "gt", "gte", "lt", "lte", "not", "equals", "contains"]);

function matchesValue(actual: unknown, condition: unknown): boolean {
    if (!isPlain(condition) || !Object.keys(condition).every((key) => OPERATORS.has(key))) {
        return same(actual, condition);
    }
    const a = comparable(actual) as number;
    for (const [operator, expected] of Object.entries(condition)) {
        const e = comparable(expected) as number;
        if (operator === "in" && !(expected as unknown[]).some((one) => same(actual, one)))
            return false;
        if (operator === "notIn" && (expected as unknown[]).some((one) => same(actual, one)))
            return false;
        if (operator === "equals" && !same(actual, expected)) return false;
        if (operator === "not" && matchesValue(actual, expected)) return false;
        if (operator === "gt" && !(actual !== null && a > e)) return false;
        if (operator === "gte" && !(actual !== null && a >= e)) return false;
        if (operator === "lt" && !(actual !== null && a < e)) return false;
        if (operator === "lte" && !(actual !== null && a <= e)) return false;
        if (operator === "contains" && !String(actual ?? "").includes(String(expected)))
            return false;
    }
    return true;
}

export function createMemoryPrisma(): MemoryPrisma {
    const tables = new Map<string, Row[]>();
    let next = 1;
    let clock = 0;
    const table = (name: string): Row[] => {
        let rows = tables.get(name);
        if (!rows) {
            rows = [];
            tables.set(name, rows);
        }
        return rows;
    };
    /** A moment that always moves forward, so an update is never mistaken for a create. */
    const stamp = (): Date => new Date(Date.now() + clock++);

    const matches = (row: Row, where: Where | undefined): boolean => {
        if (!where) return true;
        for (const [key, condition] of Object.entries(where)) {
            if (condition === undefined) continue;
            if (key === "AND") {
                if (!(condition as Where[]).every((one) => matches(row, one))) return false;
            } else if (key === "OR") {
                if (!(condition as Where[]).some((one) => matches(row, one))) return false;
            } else if (key === "NOT") {
                const list = Array.isArray(condition) ? condition : [condition];
                if ((list as Where[]).some((one) => matches(row, one))) return false;
            } else if (
                !(key in row) &&
                isPlain(condition) &&
                !Object.keys(condition).every((name) => OPERATORS.has(name))
            ) {
                // A compound unique key (`folderId_uid`), or a relation this
                // fixture does not model - the first is spread, the second is
                // refused loudly rather than matched by accident.
                const parent = row[`${key}Id`];
                if (key.includes("_")) {
                    if (!matches(row, condition)) return false;
                } else if (parent !== undefined) {
                    // A to-one relation (`account: { userId }`): its row, by the
                    // foreign key, in the table of the same name.
                    const name = `mail${key[0]?.toUpperCase() ?? ""}${key.slice(1)}`;
                    const owner = table(name).find((one) => same(one.id, parent));
                    if (!owner || !matches(owner, condition)) return false;
                } else {
                    throw new Error(`memory-prisma: relation filter "${key}" is not modelled`);
                }
            } else if (!matchesValue(row[key], condition)) {
                return false;
            }
        }
        return true;
    };

    const order = (rows: Row[], orderBy: unknown): Row[] => {
        if (!orderBy) return rows;
        const keys = (Array.isArray(orderBy) ? orderBy : [orderBy]) as Record<string, string>[];
        return [...rows].sort((left, right) => {
            for (const entry of keys) {
                for (const [key, direction] of Object.entries(entry)) {
                    const a = comparable(left[key]) as number;
                    const b = comparable(right[key]) as number;
                    if (a === b) continue;
                    const up = a < b ? -1 : 1;
                    return direction === "desc" ? -up : up;
                }
            }
            return 0;
        });
    };

    /** Scalars only: nested writes (`attachments: { create }`) are dropped. */
    const scalars = (data: Row): Row =>
        Object.fromEntries(
            Object.entries(data).filter(
                ([, value]) =>
                    !isPlain(value) ||
                    !("create" in value || "connect" in value || "createMany" in value)
            )
        );

    const apply = (row: Row, data: Row): void => {
        for (const [key, value] of Object.entries(scalars(data))) {
            if (isPlain(value) && "increment" in value) {
                row[key] = Number(row[key] ?? 0) + Number(value.increment);
            } else if (isPlain(value) && "decrement" in value) {
                row[key] = Number(row[key] ?? 0) - Number(value.decrement);
            } else if (isPlain(value) && "set" in value) {
                row[key] = value.set;
            } else {
                row[key] = value;
            }
        }
        row.updatedAt = stamp();
    };

    const model = (name: string) => {
        const rows = (): Row[] => table(name);
        const findMany = async (
            query: { where?: Where; orderBy?: unknown; take?: number; skip?: number } = {}
        ) => {
            const found = order(
                rows().filter((row) => matches(row, query.where)),
                query.orderBy
            );
            const from = query.skip ?? 0;
            const sliced =
                query.take === undefined
                    ? found.slice(from)
                    : query.take < 0
                      ? found.slice(query.take)
                      : found.slice(from, from + query.take);
            return sliced.map((row) => ({ ...row }));
        };
        const create = async ({ data }: { data: Row }) => {
            const at = stamp();
            // `id`, `createdAt` and `at` stand for the schema's own defaults.
            const row: Row = { id: `${name}_${next++}`, createdAt: at, at, ...scalars(data) };
            row.updatedAt = at;
            rows().push(row);
            return { ...row };
        };
        return {
            findMany,
            findFirst: async (query: { where?: Where; orderBy?: unknown } = {}) =>
                (await findMany({ ...query, take: 1 }))[0] ?? null,
            findUnique: async (query: { where: Where }) =>
                (await findMany({ where: query.where, take: 1 }))[0] ?? null,
            count: async (query: { where?: Where } = {}) =>
                rows().filter((row) => matches(row, query.where)).length,
            create,
            createMany: async ({ data }: { data: Row[] }) => {
                for (const one of data) await create({ data: one });
                return { count: data.length };
            },
            update: async ({ where, data }: { where: Where; data: Row }) => {
                const row = rows().find((one) => matches(one, where));
                if (!row)
                    throw Object.assign(new Error(`${name}: no row to update`), { code: "P2025" });
                apply(row, data);
                return { ...row };
            },
            updateMany: async ({ where, data }: { where?: Where; data: Row }) => {
                const hit = rows().filter((row) => matches(row, where));
                for (const row of hit) apply(row, data);
                return { count: hit.length };
            },
            upsert: async ({
                where,
                create: fresh,
                update
            }: {
                where: Where;
                create: Row;
                update: Row;
            }) => {
                const row = rows().find((one) => matches(one, where));
                if (row) {
                    apply(row, update);
                    return { ...row };
                }
                return create({ data: fresh });
            },
            delete: async ({ where }: { where: Where }) => {
                const index = rows().findIndex((row) => matches(row, where));
                if (index === -1)
                    throw Object.assign(new Error(`${name}: no row to delete`), { code: "P2025" });
                const [gone] = rows().splice(index, 1);
                return gone;
            },
            deleteMany: async ({ where }: { where?: Where } = {}) => {
                const keep = rows().filter((row) => !matches(row, where));
                const count = rows().length - keep.length;
                tables.set(name, keep);
                return { count };
            },
            groupBy: async ({ by, where }: { by: string[]; where?: Where }) => {
                const groups = new Map<string, Row[]>();
                for (const row of rows().filter((one) => matches(one, where))) {
                    const key = JSON.stringify(by.map((column) => comparable(row[column])));
                    groups.set(key, [...(groups.get(key) ?? []), row]);
                }
                return [...groups.values()].map((group) => ({
                    ...Object.fromEntries(by.map((column) => [column, group[0]?.[column]])),
                    _count: { _all: group.length }
                }));
            }
        };
    };

    const models = new Map<string, ReturnType<typeof model>>();
    const client: Record<string, unknown> = new Proxy(
        {},
        {
            get(_target, key) {
                if (typeof key !== "string") return undefined;
                if (key === "then") return undefined;
                if (key === "$transaction") {
                    return async (work: unknown) =>
                        typeof work === "function" ? work(client) : Promise.all(work as unknown[]);
                }
                if (key === "$queryRaw" || key === "$queryRawUnsafe") return async () => [];
                if (key === "$executeRaw" || key === "$executeRawUnsafe") return async () => 0;
                let held = models.get(key);
                if (!held) {
                    held = model(key);
                    models.set(key, held);
                }
                return held;
            }
        }
    );
    return { tables, client, table };
}
