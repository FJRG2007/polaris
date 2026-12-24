/**
 * A device that signs in again is a device the account knows (BUG-0396).
 *
 * The risk engine dated a device only from the one mark the session's first
 * request carried and recorded it only then: a sign-in whose first request
 * showed no mark, or a browser mark the desktop app had not kept while its
 * computer's mark stayed the same, read as new - a 7-day sign-in - and was never
 * recorded afterwards, so the next sign-in on the same computer was new again.
 *
 * Driven through the real engine and the real new-device register over an
 * in-memory copy of the rows they read and write.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@polaris/config", () => ({
    loadEnv: () => ({
        POLARIS_AUTH_SECRET: "test-secret-test-secret-test-secret",
        POLARIS_SECURE_COOKIES: false,
        POLARIS_APP_URL: "https://polaris.example.test"
    })
}));
vi.mock("next/headers", () => ({
    headers: async () => new Headers(),
    cookies: async () => ({ get: () => undefined })
}));

type Row = Record<string, unknown>;

/** Prisma's `where` as far as these queries use it: equality, `in`, `not`, `OR`. */
function matches(row: Row, where: Row): boolean {
    return Object.entries(where).every(([key, expected]) => {
        if (key === "OR") return (expected as Row[]).some((branch) => matches(row, branch));
        if (expected !== null && typeof expected === "object" && !(expected instanceof Date)) {
            const filter = expected as { in?: unknown[]; not?: unknown };
            if (filter.in) return filter.in.includes(row[key]);
            if ("not" in filter) return row[key] !== filter.not;
        }
        return row[key] === expected;
    });
}

const tables = {
    devices: new Map<string, Row>(),
    states: new Map<string, Row>(),
    risks: new Map<string, Row>()
};

function applyData(row: Row, data: Row): void {
    for (const [key, value] of Object.entries(data)) {
        if (value && typeof value === "object" && "increment" in (value as object))
            row[key] = (row[key] as number) + (value as { increment: number }).increment;
        else row[key] = value;
    }
}

const prisma = {
    riskDevice: {
        findMany: async ({ where }: { where: Row }) =>
            [...tables.devices.values()].filter((row) => matches(row, where)),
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
            const row = tables.devices.get(key);
            if (row) applyData(row, update);
            else
                tables.devices.set(key, {
                    sessions: 1,
                    flaggedAt: null,
                    firstSeenAt: new Date(),
                    lastSeenAt: new Date(),
                    ...create
                });
            return tables.devices.get(key);
        },
        count: async ({ where }: { where: Row }) =>
            [...tables.devices.values()].filter((row) => matches(row, where)).length,
        updateMany: async ({ where, data }: { where: Row; data: Row }) => {
            const { flaggedAt: _flagged, ...rest } = where;
            const hit = [...tables.devices.values()].filter(
                (row) => matches(row, rest) && row.flaggedAt !== null
            );
            for (const row of hit) applyData(row, data);
            return { count: hit.length };
        }
    },
    sessionState: {
        findFirst: async ({ where }: { where: Row }) =>
            [...tables.states.values()].find((row) => matches(row, where)) ?? null,
        count: async ({ where }: { where: Row }) =>
            [...tables.states.values()].filter((row) => matches(row, where)).length,
        updateMany: async ({ where, data }: { where: Row; data: Row }) => {
            const hit = [...tables.states.values()].filter((row) => matches(row, where));
            for (const row of hit) applyData(row, data);
            return { count: hit.length };
        }
    },
    sessionRisk: {
        upsert: async ({ where, create }: { where: { sessionId: string }; create: Row }) => {
            if (!tables.risks.has(where.sessionId)) tables.risks.set(where.sessionId, create);
            return tables.risks.get(where.sessionId);
        },
        updateMany: async ({ where, data }: { where: Row; data: Row }) => {
            const hit = [...tables.risks.values()].filter((row) => matches(row, where));
            for (const row of hit) applyData(row, data);
            return { count: hit.length };
        }
    },
    accountDevice: { count: async () => 0 },
    userSecurity: { findUnique: async () => null }
};
vi.mock("@polaris/db", () => ({ prisma, Prisma: { DbNull: null } }));
vi.mock("@polaris/auth", () => ({
    TRUST_DEVICE_COOKIE_NAMES: [],
    currentTrustedDevice: () => null
}));
vi.mock("@/lib/audit-service", () => ({ recordAudit: async () => undefined }));
vi.mock("@/lib/security-profile", () => ({ securityProfileOf: async () => null }));
vi.mock("@/lib/device-trust", () => ({ requestFromTrustedDevice: async () => false }));
vi.mock("@/lib/device-sessions/device-key", () => ({
    requestDeviceMarks: async () => ({ browserMark: null, machineMark: null })
}));
vi.mock("@/lib/session-cutoff", () => ({ cutOffSessions: () => undefined }));
vi.mock("@/lib/setting-store", () => ({
    getSetting: async () => null,
    setSetting: async () => undefined
}));
vi.mock("@/lib/ended-sessions", () => ({ recordEndedSession: async () => undefined }));

const engine = await import("../../../src/lib/session-risk/engine");
const seats = await import("../../../src/lib/session-limits");
const { NEW_DEVICE_SESSION_MINUTES } = await import("@polaris/core");

const USER = "00000000-0000-4000-8000-000000000001";
let clock = Date.parse("2026-12-13T09:00:00.000Z");
let counter = 0;

interface Marks {
    browserMark?: string | null;
    machineMark?: string | null;
}

/** A sign-in: its session row as the guard writes it, then the engine's first look. */
async function signIn(
    firstRequest: Marks,
    opts: { recordDevice?: boolean; signInMethod?: string } = {}
) {
    clock += 60 * 60_000;
    vi.setSystemTime(clock);
    const sessionId = `session-${++counter}`;
    const createdAt = new Date(clock);
    tables.states.set(sessionId, {
        sessionId,
        userId: USER,
        browserMark: firstRequest.browserMark ?? null,
        machineMark: firstRequest.machineMark ?? null,
        approval: "approved",
        stepUp: null,
        newDeviceRule: opts.recordDevice === false ? "second-step" : null,
        createdAt
    });
    await engine.openSessionRisk({
        userId: USER,
        sessionId,
        sessionCreatedAt: createdAt,
        marks: firstRequest,
        platform: null,
        country: null,
        recordDevice: opts.recordDevice,
        signInMethod: opts.signInMethod ?? null
    });
    return { sessionId, createdAt };
}

/** A later request on a session that is through every gate (`guardSession` 7a). */
async function laterRequest(session: { sessionId: string; createdAt: Date }, marks: Marks) {
    clock += 10 * 60_000;
    vi.setSystemTime(clock);
    const state = tables.states.get(session.sessionId)!;
    if (marks.browserMark) state.browserMark = marks.browserMark;
    if (marks.machineMark) state.machineMark = marks.machineMark;
    return engine.noteDeviceMarks({
        userId: USER,
        sessionId: session.sessionId,
        sessionCreatedAt: session.createdAt,
        marks: {
            browserMark: state.browserMark as string,
            machineMark: state.machineMark as string
        },
        risk: (tables.risks.get(session.sessionId) ?? null) as never
    });
}

const risk = (sessionId: string) => tables.risks.get(sessionId)!;

beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    for (const table of Object.values(tables)) table.clear();
    // Sessions end between sign-ins in the reports: only the register remembers.
    counter = 0;
});

describe("the same computer signing in twice", () => {
    it("is known the second time when the first request carried its mark", async () => {
        const first = await signIn({ browserMark: "browser-a" });
        expect(risk(first.sessionId).deviceState).toBe("new");
        tables.states.clear();
        const second = await signIn({ browserMark: "browser-a" });
        expect(risk(second.sessionId).deviceState).toBe("known");
        expect(risk(second.sessionId).ceilingMinutes).toBeNull();
    });

    it("is known the second time when its mark only arrived after the first request", async () => {
        const first = await signIn({});
        expect(risk(first.sessionId).deviceState).toBe("new");
        await laterRequest(first, { browserMark: "browser-a" });
        tables.states.clear();
        const second = await signIn({ browserMark: "browser-a" });
        expect(risk(second.sessionId).deviceState).toBe("known");
    });

    it("is known by its computer's mark when the app did not keep its browser mark", async () => {
        const first = await signIn({ browserMark: "jar-1", machineMark: "computer" });
        expect(risk(first.sessionId).deviceState).toBe("new");
        tables.states.clear();
        const second = await signIn({ browserMark: "jar-2", machineMark: "computer" });
        expect(risk(second.sessionId).deviceState).toBe("known");
        // And the new browser mark is recorded beside it.
        expect(tables.devices.has(`${USER}|jar-2`)).toBe(true);
    });

    it("is known after a device held by the new-device rule cleared it", async () => {
        const held = await signIn({ browserMark: "browser-a" }, { recordDevice: false });
        expect(tables.devices.size).toBe(0);
        expect((await seats.deviceStanding(USER, held.sessionId, ["browser-a"])).known).toBe(false);
        await seats.releaseNewDevice({
            sessionId: held.sessionId,
            userId: USER,
            browserMark: "browser-a",
            machineMark: null
        });
        tables.states.clear();
        const next = await signIn({ browserMark: "browser-a" });
        expect((await seats.deviceStanding(USER, next.sessionId, ["browser-a"])).known).toBe(true);
        expect(risk(next.sessionId).deviceState).toBe("known");
    });

    it("never makes a device known while the new-device rule still holds it", async () => {
        const held = await signIn({ browserMark: "browser-a" }, { recordDevice: false });
        tables.states.get(held.sessionId)!.newDeviceRule = "second-step";
        const standing = await seats.deviceStanding(USER, "another-session", ["browser-a"]);
        expect(standing.known).toBe(false);
    });
});

describe("a session that was taken for new", () => {
    it("gets the usual length once its device proves to be one the account knew", async () => {
        await signIn({ machineMark: "computer" });
        tables.states.clear();
        // The first request carried only a fresh browser mark the account never saw.
        const session = await signIn({ browserMark: "fresh" });
        expect(risk(session.sessionId).deviceState).toBe("new");
        expect(risk(session.sessionId).ceilingMinutes).toBe(NEW_DEVICE_SESSION_MINUTES);
        expect(await laterRequest(session, { machineMark: "computer" })).toBe(true);
        expect(risk(session.sessionId).deviceState).toBe("known");
        expect(risk(session.sessionId).ceilingMinutes).toBeNull();
    });

    it("stays new when the device was first seen with this very session", async () => {
        const session = await signIn({ browserMark: "browser-a" });
        expect(await laterRequest(session, { browserMark: "browser-a" })).toBe(false);
        expect(risk(session.sessionId).deviceState).toBe("new");
        expect(risk(session.sessionId).ceilingMinutes).toBe(NEW_DEVICE_SESSION_MINUTES);
    });

    it("is never lifted on a flagged device", async () => {
        await signIn({ machineMark: "computer" });
        tables.devices.get(`${USER}|computer`)!.flaggedAt = new Date(clock);
        tables.states.clear();
        const session = await signIn({ browserMark: "fresh" });
        expect(await laterRequest(session, { machineMark: "computer" })).toBe(false);
        expect(risk(session.sessionId).deviceState).toBe("new");
    });
});

describe("a flagged device", () => {
    function flagged() {
        tables.devices.get(`${USER}|phone`)!.flaggedAt = new Date(clock);
        tables.states.clear();
    }

    it("is trusted again after a passkey sign-in on it, and stays so", async () => {
        await signIn({ browserMark: "phone" });
        flagged();
        const session = await signIn({ browserMark: "phone" }, { signInMethod: "passkey" });
        expect(risk(session.sessionId).deviceState).not.toBe("flagged");
        expect(tables.devices.get(`${USER}|phone`)!.flaggedAt).toBeNull();
        tables.states.clear();
        const next = await signIn({ browserMark: "phone" }, { signInMethod: "password" });
        expect(risk(next.sessionId).deviceState).not.toBe("flagged");
    });

    it("stays flagged after a password sign-in", async () => {
        await signIn({ browserMark: "phone" });
        flagged();
        const session = await signIn({ browserMark: "phone" }, { signInMethod: "password" });
        expect(risk(session.sessionId).deviceState).toBe("flagged");
        expect(tables.devices.get(`${USER}|phone`)!.flaggedAt).not.toBeNull();
    });
});
