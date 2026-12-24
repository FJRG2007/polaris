/**
 * An in-memory stand-in for the tables the session guard and the session limits
 * read and write, plus the "world" around a request (address, browser, the
 * sign-in that opened the session), so a flow test can drive the real guard
 * through many requests, tabs, sign-ins and clock advances and watch what it does
 * to the same rows a deployment would hold.
 *
 * Only the Prisma calls the guard path actually makes are implemented; anything
 * else throws, so a new query shows up as a failing test rather than a silent
 * pass.
 */

import { randomUUID } from "node:crypto";

type Row = Record<string, unknown>;

// Held on the global object: a test that reloads the guard (vi.resetModules)
// loads this file again, and both copies must see the same rows.
const shared = globalThis as unknown as {
    __sessionLimitsHarness?: { tables: unknown; world: unknown };
};

function makeTables() {
    return {
        sessions: new Map<string, Row>(),
        states: new Map<string, Row>(),
        risks: new Map<string, Row>(),
        riskDevices: new Map<string, Row>(),
        accountDevices: new Set<string>(),
        ended: [] as Array<{ sessionId: string; reason: string }>
    };
}

function makeWorld() {
    return {
        userId: "00000000-0000-4000-8000-000000000001",
        isAdmin: false,
        passkeys: 0,
        canAskStep: true,
        ip: "198.51.100.10",
        browser: "laptop" as string | null,
        signIn: { method: "password", secondFactor: null as string | null, authorizedBy: null },
        settings: new Map<string, string>(),
        accountLimits: null as unknown,
        sessionMaxMinutes: 0,
        realRisk: false,
        orgLimits: [] as unknown[],
        audits: [] as Array<{ action: string; targetId?: string }>,
        notices: [] as string[]
    };
}

shared.__sessionLimitsHarness ??= { tables: makeTables(), world: makeWorld() };
export const tables = shared.__sessionLimitsHarness.tables as ReturnType<typeof makeTables>;
export const world = shared.__sessionLimitsHarness.world as ReturnType<typeof makeWorld>;

export function resetWorld(): void {
    for (const table of [
        tables.sessions,
        tables.states,
        tables.risks,
        tables.riskDevices,
        tables.accountDevices
    ])
        table.clear();
    tables.ended.length = 0;
    world.isAdmin = false;
    world.passkeys = 0;
    world.canAskStep = true;
    world.ip = "198.51.100.10";
    world.browser = "laptop";
    world.signIn = { method: "password", secondFactor: null, authorizedBy: null };
    world.settings.clear();
    world.accountLimits = null;
    world.sessionMaxMinutes = 0;
    world.realRisk = false;
    world.orgLimits = [];
    world.audits.length = 0;
    world.notices.length = 0;
}

function test(value: unknown, cond: unknown): boolean {
    if (cond === null) return value === null || value === undefined;
    if (cond instanceof Date) return value instanceof Date && value.getTime() === cond.getTime();
    if (typeof cond === "object" && !Array.isArray(cond)) {
        for (const [op, arg] of Object.entries(cond as Row)) {
            const present = value !== null && value !== undefined;
            switch (op) {
                case "not":
                    if (test(value, arg)) return false;
                    break;
                case "in":
                    if (!(arg as unknown[]).includes(value)) return false;
                    break;
                case "gt":
                    if (!present || !((value as number) > (arg as number))) return false;
                    break;
                case "gte":
                    if (!present || !((value as number) >= (arg as number))) return false;
                    break;
                case "lt":
                    if (!present || !((value as number) < (arg as number))) return false;
                    break;
                default:
                    throw new Error(`harness: unsupported operator ${op}`);
            }
        }
        return true;
    }
    return (value ?? null) === cond;
}

function matches(row: Row, where: Row | undefined): boolean {
    for (const [key, cond] of Object.entries(where ?? {})) {
        if (key === "OR") {
            if (!(cond as Row[]).some((branch) => matches(row, branch))) return false;
            continue;
        }
        if (key === "session") {
            const session = tables.sessions.get(row.sessionId as string);
            if (!session || !matches(session, cond as Row)) return false;
            continue;
        }
        if (!test(row[key], cond)) return false;
    }
    return true;
}

function ordered(rows: Row[], orderBy: unknown): Row[] {
    const keys = (Array.isArray(orderBy) ? orderBy : orderBy ? [orderBy] : []) as Array<
        Record<string, "asc" | "desc">
    >;
    return [...rows].sort((a, b) => {
        for (const key of keys) {
            const [field, direction] = Object.entries(key)[0]!;
            const left = a[field] as number | string;
            const right = b[field] as number | string;
            if (left < right) return direction === "asc" ? -1 : 1;
            if (left > right) return direction === "asc" ? 1 : -1;
        }
        return 0;
    });
}

function applyData(row: Row, data: Row): void {
    for (const [key, value] of Object.entries(data)) {
        if (value && typeof value === "object" && "increment" in (value as Row))
            row[key] = ((row[key] as number) ?? 0) + ((value as Row).increment as number);
        else row[key] = value;
    }
}

const STATE_DEFAULTS = {
    approval: "approved",
    lockedAt: null,
    appUnlocks: {},
    ip: null,
    country: null,
    userAgent: null,
    userAgentBrands: null,
    userAgentPlatform: null,
    host: null,
    deviceKey: null,
    deviceName: null,
    mobileKeyId: null,
    vpnExitIp: null,
    signInMethod: null,
    secondFactor: null,
    stepUp: null,
    authorizedBySessionId: null,
    authorizedByDevice: null,
    pinToAddress: null,
    viewAsUserId: null,
    viewAsRoleId: null,
    viewAsAt: null,
    browserMark: null,
    machineMark: null,
    limitHeldAt: null,
    displacedAt: null,
    newDeviceRule: null
};

function endSession(id: string): boolean {
    const had = tables.sessions.delete(id);
    tables.states.delete(id);
    tables.risks.delete(id);
    return had;
}

const states = (): Row[] => [...tables.states.values()];

/** Seat decisions taken one at a time per lock key, as the database's advisory lock does. */
const locks = new Map<string, Promise<void>>();

export const prisma = {
    $executeRaw: async () => 0,
    $transaction: async <T>(work: (tx: typeof prisma) => Promise<T>): Promise<T> => {
        const key = "seat";
        const before = locks.get(key) ?? Promise.resolve();
        let release!: () => void;
        const mine = new Promise<void>((resolve) => (release = resolve));
        locks.set(
            key,
            before.then(() => mine)
        );
        await before;
        try {
            return await work(prisma);
        } finally {
            release();
        }
    },
    user: {
        findUnique: async () => ({
            bannedAt: null,
            disabledAt: null,
            deletionRequestedAt: null,
            twoFactorEnabled: false,
            isAdmin: world.isAdmin,
            passwordChangeRequired: false,
            phones: [],
            security: {
                idleLockMinutes: 0,
                sessionMaxMinutes: world.sessionMaxMinutes,
                requireLoginApproval: false,
                pinHash: null,
                bindSessionsToClient: true,
                pinSessionsToAddress: "off",
                lockdownAt: null,
                sessionLimits: world.accountLimits
            }
        })
    },
    userSecurity: {
        findUnique: async () => ({
            sessionLimits: world.accountLimits,
            sessionMaxMinutes: world.sessionMaxMinutes
        })
    },
    session: {
        findUnique: async ({ where }: { where: { id: string } }) =>
            tables.sessions.get(where.id) ?? null,
        findMany: async ({ where }: { where: Row }) =>
            [...tables.sessions.values()].filter((row) => matches(row, where)),
        deleteMany: async ({ where }: { where: Row }) => {
            const doomed = [...tables.sessions.values()].filter((row) => matches(row, where));
            return { count: doomed.filter((row) => endSession(row.id as string)).length };
        }
    },
    sessionState: {
        findUnique: async ({ where, include }: { where: { sessionId: string }; include?: Row }) => {
            const row = tables.states.get(where.sessionId);
            if (!row) return null;
            return include?.risk
                ? { ...row, risk: tables.risks.get(where.sessionId) ?? null }
                : { ...row };
        },
        findFirst: async ({ where, orderBy }: { where: Row; orderBy?: unknown }) =>
            ordered(
                states().filter((row) => matches(row, where)),
                orderBy
            )[0] ?? null,
        findMany: async ({
            where,
            orderBy,
            skip,
            take
        }: {
            where: Row;
            orderBy?: unknown;
            skip?: number;
            take?: number;
        }) =>
            ordered(
                states().filter((row) => matches(row, where)),
                orderBy
            )
                .slice(skip ?? 0, (skip ?? 0) + (take ?? Infinity))
                .map((row) => ({ ...row })),
        count: async ({ where }: { where: Row }) =>
            states().filter((row) => matches(row, where)).length,
        create: async ({ data }: { data: Row }) => {
            const sessionId = data.sessionId as string;
            if (tables.states.has(sessionId)) throw new Error("unique constraint");
            if (!tables.sessions.has(sessionId)) throw new Error("foreign key");
            const now = new Date();
            const row = { ...STATE_DEFAULTS, lastSeenAt: now, createdAt: now, ...data };
            tables.states.set(sessionId, row);
            return { ...row };
        },
        update: async ({ where, data }: { where: { sessionId: string }; data: Row }) => {
            const row = tables.states.get(where.sessionId);
            if (!row) throw new Error("record not found");
            applyData(row, data);
            return { ...row };
        },
        updateMany: async ({ where, data }: { where: Row; data: Row }) => {
            const hit = states().filter((row) => matches(row, where));
            for (const row of hit) applyData(row, data);
            return { count: hit.length };
        }
    },
    sessionRisk: {
        updateMany: async ({ where, data }: { where: Row; data: Row }) => {
            const hit = [...tables.risks.values()].filter((row) => matches(row, where));
            for (const row of hit) applyData(row, data);
            return { count: hit.length };
        }
    },
    riskDevice: {
        findUnique: async ({
            where
        }: {
            where: { userId_mark: { userId: string; mark: string } };
        }) =>
            tables.riskDevices.get(`${where.userId_mark.userId}|${where.userId_mark.mark}`) ?? null,
        upsert: async ({
            where,
            create,
            update
        }: {
            where: { userId_mark: { userId: string; mark: string } };
            create: Row;
            update: Row;
        }) => {
            const key = `${where.userId_mark.userId}|${where.userId_mark.mark}`;
            const row = tables.riskDevices.get(key);
            if (row) applyData(row, update);
            else
                tables.riskDevices.set(key, {
                    sessions: 1,
                    flaggedAt: null,
                    firstSeenAt: new Date(),
                    lastSeenAt: new Date(),
                    ...create
                });
            return tables.riskDevices.get(key);
        },
        findMany: async ({ where }: { where: Row }) =>
            [...tables.riskDevices.values()].filter((row) => matches(row, where)),
        count: async ({ where }: { where: Row }) =>
            [...tables.riskDevices.values()].filter((row) => matches(row, where)).length
    },
    accountDevice: {
        count: async ({ where }: { where: { userId: string } }) =>
            [...tables.accountDevices].filter((key) => key.startsWith(`${where.userId}|`)).length
    },
    organization: {
        findMany: async () => world.orgLimits.map((sessionLimits) => ({ sessionLimits }))
    },
    passkey: {
        count: async () => world.passkeys
    }
};

export const dbModule = () => ({ prisma, Prisma: { DbNull: Symbol.for("DbNull") } });

/** A browser signing in: better-auth's session row, as the sign-in leaves it. */
export function signIn(browser: string | null = world.browser): {
    sessionId: string;
    createdAt: Date;
} {
    const sessionId = randomUUID();
    const createdAt = new Date();
    tables.sessions.set(sessionId, {
        id: sessionId,
        token: `token-${sessionId}`,
        userId: world.userId,
        createdAt,
        expiresAt: new Date(createdAt.getTime() + 30 * 24 * 60 * 60 * 1000)
    });
    world.browser = browser;
    return { sessionId, createdAt };
}

/** The mocked risk engine: dates the device exactly as the real one does. */
export const engineModule = () => ({
    deviceMarkOf: (
        marks: { browserMark?: string | null; machineMark?: string | null } | null | undefined
    ) => marks?.browserMark ?? marks?.machineMark ?? null,
    deviceMarksOf: (
        marks: { browserMark?: string | null; machineMark?: string | null } | null | undefined
    ) =>
        [...new Set([marks?.browserMark, marks?.machineMark])].filter((mark): mark is string =>
            Boolean(mark)
        ),
    noteDeviceMarks: async () => false,
    judgeSessionRisk: async () => null,
    afterStolenSession: async () => [],
    openSessionRisk: async (input: {
        userId: string;
        sessionId: string;
        marks?: { browserMark?: string | null } | null;
        recordDevice?: boolean;
    }) => {
        const mark = input.marks?.browserMark ?? null;
        if (mark && input.recordDevice !== false) {
            await prisma.riskDevice.upsert({
                where: { userId_mark: { userId: input.userId, mark } },
                create: { userId: input.userId, mark },
                update: { sessions: { increment: 1 } }
            });
        }
        tables.risks.set(input.sessionId, {
            sessionId: input.sessionId,
            userId: input.userId,
            ceilingMinutes: null
        });
    }
});

/** Every row the flow touched, normalized for comparing two runs. */
export function snapshot(): unknown {
    const ids = new Map<string, string>();
    const name = (id: unknown) => {
        if (typeof id !== "string") return id;
        if (!ids.has(id)) ids.set(id, `s${ids.size}`);
        return ids.get(id);
    };
    const clean = (row: Row) =>
        Object.fromEntries(
            Object.entries(row)
                .filter(([key]) => key !== "token" && key !== "id")
                .map(([key, value]) => [
                    key,
                    key === "sessionId"
                        ? name(value)
                        : value instanceof Date
                          ? value.getTime()
                          : value
                ])
        );
    return {
        sessions: [...tables.sessions.keys()].map(name),
        states: [...tables.states.values()].map(clean),
        devices: [...tables.riskDevices.values()].map(clean),
        ended: tables.ended.map((entry) => ({ ...entry, sessionId: name(entry.sessionId) }))
    };
}
