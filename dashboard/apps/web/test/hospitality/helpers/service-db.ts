/**
 * An in-memory stand-in for the order, payment and till tables: any model is a
 * table of rows, filtered by plain equality, `in`, `notIn`, `not`, `gte` and
 * `is: null`, with an order's lines and payments joined. A transaction runs on
 * the same tables, so it shows what a path writes, not what a database locks.
 */

export type Row = Record<string, any>;

export function serviceDb() {
    const tables: Record<string, Row[]> = {};
    /** Run once, before the next write to a model: what another till did meanwhile. */
    const before: Record<string, (() => void) | undefined> = {};
    let seq = 0;
    const rows = (model: string) => (tables[model] ??= []);

    const matches = (row: Row, where: Row = {}): boolean =>
        Object.entries(where).every(([field, cond]) => {
            if (cond === undefined) return true;
            if (field === "OR") return (cond as Row[]).some((w) => matches(row, w));
            const value = row[field] ?? null;
            if (cond === null || typeof cond !== "object" || cond instanceof Date) return value === cond;
            if ("is" in cond) return value === null;
            if ("in" in cond) return cond.in.includes(value);
            if ("notIn" in cond) return !cond.notIn.includes(value);
            if ("not" in cond) return value !== cond.not;
            if (["gt", "gte", "lt", "lte"].some((op) => op in cond))
                return (
                    value !== null &&
                    (cond.gt === undefined || value > cond.gt) &&
                    (cond.gte === undefined || value >= cond.gte) &&
                    (cond.lt === undefined || value < cond.lt) &&
                    (cond.lte === undefined || value <= cond.lte)
                );
            return true;
        });

    const joined = (model: string, row: Row, query: Row = {}): Row => {
        const out = { ...row };
        const wanted = { ...query.include, ...query.select };
        if (model === "hospitalityOrder")
            for (const [name, child] of [
                ["lines", "hospitalityOrderLine"],
                ["payments", "hospitalityPayment"],
                ["refunds", "hospitalityRefund"]
            ] as const) {
                if (!wanted[name]) continue;
                const where = typeof wanted[name] === "object" ? wanted[name].where : undefined;
                out[name] = rows(child).filter((r) => r.orderId === row.id && matches(r, where));
            }
        if (wanted._count) out._count = { payments: rows("hospitalityPayment").filter((p) => p.orderId === row.id && matches(p, wanted._count.select.payments.where)).length };
        return out;
    };

    const patch = (row: Row, data: Row) => {
        for (const [key, value] of Object.entries(data)) {
            if (value === undefined) continue;
            row[key] = value && typeof value === "object" && "increment" in value ? (row[key] ?? 0) + value.increment : value;
        }
    };

    const model = (name: string) => {
        const find = (query: Row = {}) => rows(name).filter((r) => matches(r, query.where));
        const hook = () => {
            const run = before[name];
            delete before[name];
            run?.();
        };
        const add = (data: Row) => {
            const row = { id: `row-${++seq}`, createdAt: new Date(), ...data };
            rows(name).push(row);
            return row;
        };
        return {
            findMany: async (q: Row = {}) => find(q).map((r) => joined(name, r, q)),
            findFirst: async (q: Row = {}) => (find(q)[0] ? joined(name, find(q)[0]!, q) : null),
            findUnique: async (q: Row) => (find(q)[0] ? joined(name, find(q)[0]!, q) : null),
            findUniqueOrThrow: async (q: Row) => {
                if (!find(q)[0]) throw new Error(`no ${name}`);
                return joined(name, find(q)[0]!, q);
            },
            count: async (q: Row = {}) => find(q).length,
            aggregate: async () => ({ _sum: {} }),
            groupBy: async () => [],
            create: async ({ data }: Row) => (hook(), add(data)),
            createMany: async ({ data, skipDuplicates }: Row) => {
                hook();
                let count = 0;
                for (const one of data as Row[]) {
                    if (one.id && rows(name).some((r) => r.id === one.id)) {
                        if (skipDuplicates) continue;
                        throw new Error(`duplicate ${name} ${one.id}`);
                    }
                    add(one);
                    count += 1;
                }
                return { count };
            },
            update: async ({ where, data }: Row) => {
                hook();
                const row = find({ where })[0];
                if (!row) throw new Error(`no ${name}`);
                patch(row, data);
                return { ...row };
            },
            updateMany: async ({ where, data }: Row) => {
                hook();
                const hit = find({ where });
                hit.forEach((row) => patch(row, data));
                return { count: hit.length };
            },
            upsert: async ({ create }: Row) => add({ value: 1, ...create }),
            delete: async ({ where }: Row) => {
                const row = find({ where })[0]!;
                tables[name] = rows(name).filter((r) => r !== row);
                return row;
            },
            deleteMany: async ({ where }: Row) => {
                const hit = new Set(find({ where }));
                tables[name] = rows(name).filter((r) => !hit.has(r));
                return { count: hit.size };
            }
        };
    };

    const models = new Map<string, ReturnType<typeof model>>();
    const prisma: any = new Proxy(
        {},
        {
            get: (_, name: string) => {
                if (name === "$transaction") return async (run: (tx: unknown) => unknown) => run(prisma);
                if (name === "then") return undefined;
                if (!models.has(name)) models.set(name, model(name));
                return models.get(name);
            }
        }
    );

    return {
        prisma,
        rows,
        before,
        reset: () => {
            for (const key of Object.keys(tables)) delete tables[key];
            for (const key of Object.keys(before)) delete before[key];
        }
    };
}
