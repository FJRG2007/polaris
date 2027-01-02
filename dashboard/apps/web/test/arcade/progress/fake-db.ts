/**
 * The few Prisma calls progress makes, over arrays, with enough of `where` to
 * ask who may be seen: AND, OR, NOT, `some`, `is`, `in`, `lt` and `gt`.
 */

type Row = Record<string, any>;

export function matches(row: Row | null | undefined, where: any): boolean {
    return Object.entries(where ?? {}).every(([key, want]: [string, any]) => {
        if (key === "AND") return want.every((each: any) => matches(row, each));
        if (key === "OR") return want.some((each: any) => matches(row, each));
        if (key === "NOT") return !want.some((each: any) => matches(row, each));
        const value = row?.[key];
        if (want === null || typeof want !== "object") return (value ?? null) === want;
        if (want instanceof Date) return value === want;
        if ("some" in want) return (value ?? []).some((each: Row) => matches(each, want.some));
        if ("is" in want) return value != null && matches(value, want.is);
        if ("in" in want) return want.in.includes(value);
        if ("lt" in want) return value < want.lt;
        if ("gt" in want) return value > want.gt;
        if ("not" in want) return (value ?? null) !== want.not;
        if ("equals" in want) return JSON.stringify(value) === JSON.stringify(want.equals);
        if ("gte" in want) return value >= want.gte;
        if ("startsWith" in want) return String(value).startsWith(want.startsWith);
        // A related row, or else a compound key such as userId_game
        return matches(value ?? row, want);
    });
}

function table(
    rows: Row[],
    unique: readonly string[] = [],
    defaults: () => Row = () => ({})
) {
    const clash = (data: Row) =>
        unique.length && rows.some((row) => unique.every((key) => row[key] === data[key]));
    const apply = (row: Row, data: Row) => {
        for (const [key, value] of Object.entries(data))
            row[key] =
                value !== null && typeof value === "object" && "increment" in value
                    ? row[key] + value.increment
                    : value;
        return row;
    };
    return {
        rows,
        createMany: async ({ data }: { data: Row[] }) => {
            let count = 0;
            for (const each of data) {
                if (clash(each)) continue;
                rows.push({ unlockedAt: new Date(), ...defaults(), ...each });
                count += 1;
            }
            return { count };
        },
        count: async ({ where }: any = {}) => rows.filter((row) => matches(row, where)).length,
        create: async ({ data }: { data: Row }) => {
            rows.push({ ...data });
            return { ...data };
        },
        updateMany: async ({ where, data }: any) => {
            const found = rows.filter((row) => matches(row, where));
            for (const row of found) apply(row, data);
            return { count: found.length };
        },
        findMany: async ({ where, orderBy, take }: any = {}) => {
            const found = rows.filter((row) => matches(row, where));
            if (Array.isArray(orderBy))
                found.sort((a, b) => b.xp - a.xp || a.userId.localeCompare(b.userId));
            return found.slice(0, take ?? found.length).map((row) => ({ ...row }));
        },
        groupBy: async ({ by, where, _max }: any) => {
            const [key, max] = [by[0] as string, Object.keys(_max)[0]!];
            const best = new Map<string, number>();
            for (const row of rows.filter((each) => matches(each, where)))
                best.set(row[key], Math.max(best.get(row[key]) ?? 0, row[max] ?? 0));
            return [...best].map(([group, value]) => ({ [key]: group, _max: { [max]: value } }));
        },
        findUnique: async ({ where }: any) => rows.find((row) => matches(row, where)) ?? null,
        upsert: async ({ where, create, update }: any) => {
            const found = rows.find((row) => matches(row, where));
            if (found) return { ...apply(found, update) };
            const made = {
                wins: 0,
                losses: 0,
                draws: 0,
                played: 0,
                streak: 0,
                bestStreak: 0,
                bestScore: null,
                fastestWinMs: null,
                xp: 0,
                points: 0,
                pointsBefore: 0,
                winDay: null,
                bestGuesses: null,
                ...create
            };
            rows.push(made);
            return { ...made };
        },
        update: async ({ where, data }: any) =>
            apply(rows.find((row) => matches(row, where))!, data)
    };
}

export function fakeDb() {
    const db = {
        arcadeMatchResult: table([], ["matchId", "userId"]),
        arcadeGameProgress: table([]),
        arcadeAchievement: table([], ["userId", "achievementId"]),
        arcadeProfile: table([]),
        arcadeWordAttempt: table([], ["userId", "key"], () => ({
            guesses: [],
            solved: false,
            points: 0,
            durationMs: 0,
            startedAt: new Date(),
            finishedAt: null
        })),
        arcadeDailyStanding: table([]),
        arcadeChallenge: table([]),
        setting: table([], ["key"]),
        organization: table([]),
        organizationMember: table([]),
        $transaction: async (work: (tx: any) => unknown) => work(db)
    };
    return db;
}
