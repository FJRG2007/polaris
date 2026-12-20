/**
 * An in-memory stand-in for the two tables that hold the devices a router has seen,
 * with the few `where` shapes the store uses. Shared by the tests that read clients.
 */

type Row = Record<string, unknown> & { id: string };
type Where = Record<string, unknown>;

let counter = 0;
const nextId = () => `00000000-0000-7000-8000-${String(++counter).padStart(12, "0")}`;

function matches(row: Row, where: Where): boolean {
    return Object.entries(where).every(([field, want]) => {
        if (field === "OR") return (want as Where[]).some((one) => matches(row, one));
        const have = row[field];
        if (want instanceof Date) return have instanceof Date && have.getTime() === want.getTime();
        if (want !== null && typeof want === "object") {
            const rule = want as Record<string, unknown>;
            if ("in" in rule) return (rule.in as unknown[]).includes(have);
            if ("not" in rule) return have !== rule.not;
            if ("lt" in rule)
                return have instanceof Date
                    ? have.getTime() < (rule.lt as Date).getTime()
                    : String(have) < String(rule.lt);
            if ("startsWith" in rule) return String(have).startsWith(String(rule.startsWith));
            if ("contains" in rule)
                return String(have).toLowerCase().includes(String(rule.contains).toLowerCase());
            return false;
        }
        return have === want;
    });
}

function table(rows: Row[], keys: readonly string[]) {
    const same = (a: Row, b: Row) => keys.every((key) => a[key] === b[key]);
    return {
        findMany: async (args: {
            where?: Where;
            orderBy?: Record<string, "asc" | "desc">[] | Record<string, "asc" | "desc">;
            take?: number;
        }) => {
            const list = rows.filter((row) => matches(row, args.where ?? {}));
            const order = [args.orderBy ?? []].flat();
            list.sort((a, b) => {
                for (const one of order) {
                    const [field, way] = Object.entries(one)[0]!;
                    const x = a[field] instanceof Date ? (a[field] as Date).getTime() : a[field];
                    const y = b[field] instanceof Date ? (b[field] as Date).getTime() : b[field];
                    if (x === y) continue;
                    return ((x as number) < (y as number) ? -1 : 1) * (way === "desc" ? -1 : 1);
                }
                return 0;
            });
            return list.slice(0, args.take ?? list.length).map((row) => ({ ...row }));
        },
        createMany: async (args: { data: Record<string, unknown>[]; skipDuplicates?: boolean }) => {
            let count = 0;
            for (const data of args.data) {
                const row = { id: nextId(), name: "", network: "", ...data } as Row;
                if (rows.some((one) => same(one, row))) continue;
                rows.push(row);
                count += 1;
            }
            return { count };
        },
        updateMany: async (args: { where: Where; data: Record<string, unknown> }) => {
            const hit = rows.filter((row) => matches(row, args.where));
            for (const row of hit) Object.assign(row, args.data);
            return { count: hit.length };
        },
        upsert: async (args: {
            where: { routerId_mac: { routerId: string; mac: string } };
            create: Record<string, unknown>;
            update: Record<string, unknown>;
        }) => {
            const found = rows.find((row) => matches(row, args.where.routerId_mac));
            if (found) return Object.assign(found, args.update);
            const row = { id: nextId(), name: "", ...args.create } as Row;
            rows.push(row);
            return row;
        },
        deleteMany: async (args: { where: Where }) => {
            const keep = rows.filter((row) => !matches(row, args.where));
            const count = rows.length - keep.length;
            rows.splice(0, rows.length, ...keep);
            return { count };
        },
        count: async (args: { where?: Where } = {}) =>
            rows.filter((row) => matches(row, args.where ?? {})).length
    };
}

export function knownDb() {
    const known: Row[] = [];
    const addresses: Row[] = [];
    /** What the bulk address statement was handed, one entry per call. */
    const upserts: { routerId: string; macs: string[]; addresses: string[] }[] = [];
    const prisma = {
        routerKnownClient: table(known, ["routerId", "mac"]),
        routerClientAddress: table(addresses, ["routerId", "mac", "address"]),
        $executeRaw: async (_sql: TemplateStringsArray, ...values: unknown[]) => {
            const [routerId, stamp, , macs, list, networks] = values as [
                string,
                Date,
                Date,
                string[],
                string[],
                string[]
            ];
            upserts.push({ routerId, macs, addresses: list });
            macs.forEach((mac, at) => {
                const row = addresses.find(
                    (one) =>
                        one.routerId === routerId && one.mac === mac && one.address === list[at]
                );
                if (row) row.lastSeen = stamp;
                else
                    addresses.push({
                        id: nextId(),
                        routerId,
                        mac,
                        address: list[at]!,
                        network: networks[at]!,
                        firstSeen: stamp,
                        lastSeen: stamp
                    });
            });
            return macs.length;
        }
    };
    return {
        known,
        addresses,
        upserts,
        prisma,
        reset() {
            known.length = 0;
            addresses.length = 0;
            upserts.length = 0;
        }
    };
}
