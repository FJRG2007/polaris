/**
 * An in-memory stand-in for the Prisma client, covering the delegate calls the
 * auth data layer makes (and the ones the library's Prisma adapter makes), so
 * both can be run over identical tables and the rows compared.
 */

type Row = Record<string, unknown>;
type Where = Record<string, unknown>;

const OPERATORS = new Set([
    "equals",
    "in",
    "notIn",
    "not",
    "lt",
    "lte",
    "gt",
    "gte",
    "contains",
    "startsWith",
    "endsWith",
    "mode"
]);

function comparable(value: unknown): unknown {
    return value instanceof Date ? value.valueOf() : value;
}

function matchesValue(actual: unknown, condition: unknown): boolean {
    if (
        condition !== null &&
        typeof condition === "object" &&
        !(condition instanceof Date) &&
        Object.keys(condition).every((key) => OPERATORS.has(key))
    ) {
        const c = condition as Record<string, unknown>;
        const a = comparable(actual) as never;
        if ("equals" in c && comparable(c.equals) !== a) return false;
        if ("in" in c && !(c.in as unknown[]).map(comparable).includes(a)) return false;
        if ("notIn" in c && (c.notIn as unknown[]).map(comparable).includes(a)) return false;
        if ("not" in c) {
            const inner = c.not;
            const nested = inner !== null && typeof inner === "object" && !(inner instanceof Date);
            if (nested ? matchesValue(actual, inner) : comparable(inner) === a) return false;
        }
        if ("lt" in c && !(a < (comparable(c.lt) as never))) return false;
        if ("lte" in c && !(a <= (comparable(c.lte) as never))) return false;
        if ("gt" in c && !(a > (comparable(c.gt) as never))) return false;
        if ("gte" in c && !(a >= (comparable(c.gte) as never))) return false;
        if ("contains" in c && !String(actual).includes(String(c.contains))) return false;
        if ("startsWith" in c && !String(actual).startsWith(String(c.startsWith))) return false;
        if ("endsWith" in c && !String(actual).endsWith(String(c.endsWith))) return false;
        return true;
    }
    return comparable(actual) === comparable(condition);
}

function matches(row: Row, where: Where | undefined): boolean {
    if (!where) return true;
    return Object.entries(unique(where)).every(([key, condition]) => {
        if (key === "AND") return (condition as Where[]).every((part) => matches(row, part));
        if (key === "OR") return (condition as Where[]).some((part) => matches(row, part));
        if (key === "NOT") return !matches(row, condition as Where);
        return matchesValue(row[key], condition);
    });
}

/** A write's fields, `{ increment }` applied to what the row already holds. */
function written(row: Row, data: Row): Row {
    return Object.fromEntries(
        Object.entries(data).map(([key, value]) => {
            const by = (value as { increment?: unknown } | null)?.increment;
            return [key, typeof by === "number" ? Number(row[key] ?? 0) + by : value];
        })
    );
}

export class NotFound extends Error {
    readonly code = "P2025";
    constructor() {
        super("Record to update not found.");
        this.name = "PrismaClientKnownRequestError";
    }
}

export interface FakePrisma {
    tables: Record<string, Row[]>;
    /** Throw this from every call while set. */
    failWith: Error | null;
    client: Record<string, unknown>;
}

const RELATIONS: Record<string, Record<string, { table: string; key: string }>> = {
    session: { user: { table: "user", key: "userId" } },
    account: { user: { table: "user", key: "userId" } }
};

/** A compound unique key (`{ a_b: { a, b } }`) as the plain filter it stands for. */
function unique(where: Where): Where {
    const out: Where = {};
    for (const [key, value] of Object.entries(where)) {
        if (key.includes("_") && value && typeof value === "object" && !(value instanceof Date))
            Object.assign(out, value);
        else out[key] = value;
    }
    return out;
}

export function fakePrisma(
    seed: Partial<Record<string, Row[]>> = {},
    options: { readonly lazyTables?: boolean } = {}
): FakePrisma {
    const fake: FakePrisma = {
        tables: {
            user: [],
            session: [],
            account: [],
            verification: [],
            twoFactor: [],
            ...seed
        } as Record<string, Row[]>,
        failWith: null,
        client: {}
    };
    const project = (table: string, row: Row, select?: Record<string, unknown>): Row => {
        const copy = { ...row };
        if (!select) return copy;
        const out: Row = {};
        for (const [key, wanted] of Object.entries(select)) {
            if (!wanted) continue;
            const relation = RELATIONS[table]?.[key];
            if (relation) {
                const related = fake.tables[relation.table]!.find(
                    (candidate) => candidate.id === row[relation.key]
                );
                out[key] = related
                    ? project(
                          relation.table,
                          related,
                          typeof wanted === "object"
                              ? ((wanted as { select?: Record<string, unknown> }).select ??
                                    undefined)
                              : undefined
                      )
                    : null;
            } else out[key] = copy[key];
        }
        return out;
    };
    const guard = () => {
        if (fake.failWith) throw fake.failWith;
    };
    const delegate = (table: string) => ({
        create: async ({ data, select }: { data: Row; select?: Record<string, unknown> }) => {
            guard();
            const row = { ...data };
            fake.tables[table]!.push(row);
            return project(table, row, select);
        },
        findFirst: async ({
            where,
            select
        }: {
            where?: Where;
            select?: Record<string, unknown>;
        }) => {
            guard();
            const row = fake.tables[table]!.find((candidate) => matches(candidate, where));
            return row ? project(table, row, select) : null;
        },
        findUnique: async ({
            where,
            select
        }: {
            where?: Where;
            select?: Record<string, unknown>;
        }) => {
            guard();
            const row = fake.tables[table]!.find((candidate) => matches(candidate, where));
            return row ? project(table, row, select) : null;
        },
        findMany: async ({
            where,
            take,
            skip,
            orderBy,
            select
        }: {
            where?: Where;
            take?: number;
            skip?: number;
            orderBy?: Record<string, "asc" | "desc">;
            select?: Record<string, unknown>;
        }) => {
            guard();
            let rows = fake.tables[table]!.filter((candidate) => matches(candidate, where));
            if (orderBy) {
                const [[field, direction]] = Object.entries(orderBy) as [[string, string]];
                rows = [...rows].sort((a, b) => {
                    const x = comparable(a[field]) as number;
                    const y = comparable(b[field]) as number;
                    return (x < y ? -1 : x > y ? 1 : 0) * (direction === "desc" ? -1 : 1);
                });
            }
            rows = rows.slice(skip ?? 0, take === undefined ? undefined : (skip ?? 0) + take);
            return rows.map((row) => project(table, row, select));
        },
        count: async ({ where }: { where?: Where }) => {
            guard();
            return fake.tables[table]!.filter((candidate) => matches(candidate, where)).length;
        },
        update: async ({
            where,
            data,
            select
        }: {
            where: Where;
            data: Row;
            select?: Record<string, unknown>;
        }) => {
            guard();
            const row = fake.tables[table]!.find((candidate) => matches(candidate, where));
            if (!row) throw new NotFound();
            Object.assign(row, written(row, data));
            return project(table, row, select);
        },
        updateMany: async ({ where, data }: { where?: Where; data: Row }) => {
            guard();
            const rows = fake.tables[table]!.filter((candidate) => matches(candidate, where));
            for (const row of rows) Object.assign(row, written(row, data));
            return { count: rows.length };
        },
        delete: async ({ where }: { where: Where }) => {
            guard();
            const index = fake.tables[table]!.findIndex((candidate) => matches(candidate, where));
            if (index === -1) throw new NotFound();
            const [row] = fake.tables[table]!.splice(index, 1);
            return row;
        },
        deleteMany: async ({ where }: { where?: Where }) => {
            guard();
            const before = fake.tables[table]!.length;
            fake.tables[table] = fake.tables[table]!.filter(
                (candidate) => !matches(candidate, where)
            );
            return { count: before - fake.tables[table]!.length };
        },
        upsert: async ({
            where,
            create,
            update,
            select
        }: {
            where: Where;
            create: Row;
            update: Row;
            select?: Record<string, unknown>;
        }) => {
            guard();
            const row = fake.tables[table]!.find((candidate) => matches(candidate, unique(where)));
            if (row) {
                Object.assign(row, update);
                return project(table, row, select);
            }
            const created = { ...unique(where), ...create };
            fake.tables[table]!.push(created);
            return project(table, created, select);
        }
    });
    for (const table of Object.keys(fake.tables)) fake.client[table] = delegate(table);
    fake.client.$transaction = async (work: unknown) =>
        Array.isArray(work) ? Promise.all(work) : (work as (client: unknown) => unknown)(fake.client);
    if (options.lazyTables) {
        // Any other model the code under test touches starts as an empty table.
        fake.client = new Proxy(fake.client, {
            get(target, key) {
                if (typeof key !== "string" || key.startsWith("$") || key in target)
                    return target[key as string];
                fake.tables[key] ??= [];
                return (target[key] = delegate(key));
            }
        });
    }
    return fake;
}
