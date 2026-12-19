/**
 * An in-memory stand-in for the Prisma calls the backup engine and console make,
 * with the relations they filter by (a point's copies, a copy's destination) and
 * Postgres' place for NULL when a column is sorted. Rows are edited directly by a
 * test, which is how a crash would have left them.
 */

type Row = Record<string, any>;

const DEFAULTS: Record<string, () => Row> = {
    protectedResource: () => ({
        kind: "deploy-volume",
        selector: "deploy-volume:one",
        name: "One",
        config: "{}",
        status: "active",
        planId: null,
        lastBackupAt: null,
        nextDueAt: null,
        copyCount: 0,
        sizeBytes: 0n
    }),
    recoveryPoint: () => ({
        takenAt: new Date(),
        expiresAt: null,
        sizeBytes: 0n,
        status: "creating",
        error: null
    }),
    recoveryPointCopy: () => ({ status: "pending", error: null, sizeBytes: 0n, sealedWith: null }),
    backupJob: () => ({ startedAt: new Date(), finishedAt: null, status: "running" })
};

const raw = (value: unknown): any =>
    value instanceof Date ? value.getTime() : value === undefined ? null : value;

const compare = (left: unknown, right: unknown): number => {
    const [a, b] = [raw(left), raw(right)];
    return a < b ? -1 : a > b ? 1 : 0;
};

const OPERATORS: Record<string, (value: unknown, operand: any) => boolean> = {
    in: (value, operand) => operand.some((item: unknown) => raw(item) === raw(value)),
    notIn: (value, operand) => !operand.some((item: unknown) => raw(item) === raw(value)),
    not: (value, operand) => raw(value) !== raw(operand),
    lt: (value, operand) => raw(value) !== null && compare(value, operand) < 0,
    lte: (value, operand) => raw(value) !== null && compare(value, operand) <= 0,
    gt: (value, operand) => raw(value) !== null && compare(value, operand) > 0,
    contains: (value, operand) => String(value).toLowerCase().includes(operand.toLowerCase()),
    mode: () => true,
    some: (value, operand) => (value as Row[]).some((item) => matches(item, operand)),
    none: (value, operand) => !(value as Row[]).some((item) => matches(item, operand))
};

function matches(row: Row, where: Row = {}): boolean {
    return Object.entries(where).every(([key, wanted]) => {
        if (key === "AND") return wanted.every((part: Row) => matches(row, part));
        if (key === "OR") return wanted.some((part: Row) => matches(row, part));
        if (wanted === undefined) return true;
        const value = row[key];
        if (wanted === null || typeof wanted !== "object" || wanted instanceof Date)
            return raw(value) === raw(wanted);
        if (Object.keys(wanted).every((name) => name in OPERATORS))
            return Object.entries(wanted).every(([name, operand]) =>
                OPERATORS[name]!(value, operand)
            );
        return Boolean(value) && matches(value, wanted);
    });
}

/** NULL sorts after every value, as Postgres has it, unless the order says otherwise. */
function ordered(rows: Row[], orderBy: Row | Row[] = []): Row[] {
    return [...rows].sort((left, right) => {
        for (const order of [orderBy].flat()) {
            const [key, how] = Object.entries(order)[0]!;
            const direction = typeof how === "string" ? how : how.sort;
            const nulls =
                (typeof how === "object" && how.nulls) || (direction === "asc" ? "last" : "first");
            const [a, b] = [raw(left[key]), raw(right[key])];
            if (a === b) continue;
            if (a === null || b === null) return (a === null) === (nulls === "last") ? 1 : -1;
            return direction === "asc" ? compare(a, b) : -compare(a, b);
        }
        return 0;
    });
}

export function createFakeBackups() {
    const tables: Record<string, Row[]> = {};
    const table = (name: string) => (tables[name] ??= []);
    let next = 0;
    const newId = () => `0192f0aa-0000-7000-8000-${String(++next).padStart(12, "0")}`;

    /** A row with what it points at, as a filter or a `select` reaches it. */
    const related = (name: string, row: Row): Row => {
        const find = (other: string, id: string) => table(other).find((one) => one.id === id);
        if (name === "recoveryPoint")
            return {
                ...row,
                resource: find("protectedResource", row.resourceId),
                copies: table("recoveryPointCopy")
                    .filter((copy) => copy.pointId === row.id)
                    .map((copy) => ({
                        ...copy,
                        destination: find("backupDestination", copy.destinationId)
                    }))
            };
        if (name === "recoveryPointCopy")
            return {
                ...row,
                point: find("recoveryPoint", row.pointId),
                destination: find("backupDestination", row.destinationId)
            };
        if (name === "backupPlanDestination")
            return { ...row, destination: find("backupDestination", row.destinationId) };
        return { ...row };
    };

    const model = (name: string) => {
        const chosen = (where?: Row) =>
            table(name).filter((row) => matches(related(name, row), where));
        const many = async (args: Row = {}) =>
            ordered(chosen(args.where), args.orderBy)
                .slice(0, args.take)
                .map((row) => related(name, row));
        const one = async (args: Row = {}) => (await many(args))[0] ?? null;
        const only = (where: Row) => {
            const row = chosen(where)[0];
            if (!row) throw new Error(`No ${name} row`);
            return row;
        };
        return {
            findMany: many,
            findFirst: one,
            findUnique: async (args: Row) => {
                const compound = args.where.ownerId_selector;
                return one({ ...args, where: compound ?? args.where });
            },
            count: async (args: Row = {}) => chosen(args.where).length,
            aggregate: async (args: Row) => {
                const rows = chosen(args.where);
                const max = (key: string) =>
                    rows
                        .map((row) => row[key])
                        .reduce((a, b) => (compare(a, b) >= 0 ? a : b), null);
                return {
                    _count: { _all: rows.length },
                    _max: Object.fromEntries(
                        Object.keys(args._max ?? {}).map((key) => [key, max(key)])
                    )
                };
            },
            create: async ({ data }: Row) => {
                const row: Row = {
                    id: newId(),
                    createdAt: new Date(),
                    ...DEFAULTS[name]?.(),
                    ...data
                };
                table(name).push(row);
                return { ...row };
            },
            update: async ({ where, data }: Row) => ({ ...Object.assign(only(where), data) }),
            updateMany: async ({ where, data }: Row) => {
                const rows = chosen(where);
                for (const row of rows) Object.assign(row, data);
                return { count: rows.length };
            },
            delete: async ({ where }: Row) => {
                const row = only(where);
                tables[name] = table(name).filter((held) => held !== row);
            },
            deleteMany: async ({ where }: Row = {}) => {
                const rows = new Set(chosen(where));
                tables[name] = table(name).filter((row) => !rows.has(row));
                return { count: rows.size };
            }
        };
    };

    const models: Record<string, ReturnType<typeof model>> = {};
    /** One transaction at a time, as the lock the real one takes makes them. */
    let last: Promise<unknown> = Promise.resolve();
    const own: Row = {
        $executeRaw: async () => 0,
        $transaction: (run: (tx: unknown) => Promise<unknown>) => {
            const mine = last.then(() => run(prisma));
            last = mine.catch(() => undefined);
            return mine;
        }
    };
    const prisma = new Proxy({} as Record<string, ReturnType<typeof model>>, {
        get: (_target, name: string) => own[name] ?? (models[name] ??= model(name))
    });
    return {
        prisma,
        table,
        reset: () => {
            for (const name of Object.keys(tables)) tables[name] = [];
        }
    };
}
