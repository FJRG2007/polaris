/**
 * The risk engine end to end on its two server entry points, the database and
 * the request replaced:
 *
 * - `judgeSessionRisk` (run by the session guard on every request): an old rotor
 *   generation after a newer one, and a hinted system change, are breaches; soft
 *   signals are only recorded.
 * - The proof route: a device key that answers wrongly ends the session as
 *   stolen; a right answer proves it. A key that is only gone (storage wiped by
 *   the browser after a week unused, site data cleared) never ends it: it asks
 *   for the second step again and then enrolls a new key.
 */

import { createHmac } from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@polaris/config", () => ({
    loadEnv: () => ({
        POLARIS_AUTH_SECRET: "test-secret-test-secret-test-secret",
        POLARIS_SECURE_COOKIES: false
    })
}));

const request = { cookie: "", platform: "Windows" as string | null };
const jar = new Map<string, string>();
vi.mock("next/headers", () => ({
    headers: async () => new Headers({ cookie: request.cookie }),
    cookies: async () => ({
        get: (name: string) => (jar.has(name) ? { value: jar.get(name) } : undefined),
        set: (name: string, value: string) => jar.set(name, value)
    })
}));

interface Row {
    sessionId: string;
    userId: string;
    issuedPlatform: string | null;
    rotorIssued: number;
    rotorSeen: number;
    rotorSeenAt: Date | null;
    rotorLostAt: Date | null;
    keyId: string | null;
    pendingKeyId: string | null;
    provenAt: Date | null;
    proofOverdueSince: Date | null;
    dbscId: string | null;
    dbscOverdueSince: Date | null;
    privateMode: boolean | null;
    fingerprint: unknown;
    addressTrail: unknown;
    score: number;
    level: string;
    reasons: unknown;
    deviceState: string | null;
    ceilingMinutes: number | null;
    stepUpFactor: number | null;
    policyReasons: unknown;
}
const rows = new Map<string, Row>();
const marks = new Map<string, { browserMark: string | null; machineMark: string | null }>();
const riskDevices: { userId: string; mark: string; recognition: unknown }[] = [];
const updates: unknown[] = [];
/** The network operator each address belongs to, where a test names one. */
const operators = new Map<string, string>();
vi.mock("@/lib/ip-location", () => ({
    locate: async (ip: string) => ({ network: operators.get(ip) ?? null })
}));
const prisma = {
    sessionRisk: {
        findUnique: async ({ where }: { where: { sessionId: string } }) =>
            rows.get(where.sessionId) ?? null,
        create: async ({ data }: { data: Row }) => data,
        count: async () => 0,
        findMany: async () => [...rows.values()],
        update: async ({
            where,
            data
        }: {
            where: { sessionId: string };
            data: Record<string, unknown>;
        }) => {
            const row = rows.get(where.sessionId) as Row;
            updates.push(data);
            for (const [key, value] of Object.entries(data)) {
                if (value && typeof value === "object" && "increment" in (value as object))
                    (row as unknown as Record<string, number>)[key] += (
                        value as { increment: number }
                    ).increment;
                else (row as unknown as Record<string, unknown>)[key] = value;
            }
            return row;
        },
        updateMany: async ({
            where,
            data
        }: {
            where: Record<string, unknown>;
            data: Record<string, unknown>;
        }) => {
            updates.push(data);
            const row = rows.get(where.sessionId as string);
            if (!row) return { count: 1 };
            const matches = Object.entries(where).every(
                ([key, value]) => (row as unknown as Record<string, unknown>)[key] === value
            );
            if (!matches) return { count: 0 };
            Object.assign(row, data);
            return { count: 1 };
        }
    },
    userSecurity: { findUnique: async () => null },
    session: { findUnique: async () => ({ createdAt: new Date() }) },
    sessionState: {
        findUnique: async ({ where }: { where: { sessionId: string } }) =>
            marks.get(where.sessionId) ?? null
    },
    riskDevice: {
        findMany: async ({ where }: { where: { userId: string; mark?: { notIn: string[] } } }) =>
            riskDevices.filter(
                (device) =>
                    device.userId === where.userId &&
                    device.recognition !== null &&
                    !where.mark?.notIn.includes(device.mark)
            ),
        updateMany: async ({
            where,
            data
        }: {
            where: { userId: string; mark: { in: string[] } };
            data: { recognition: unknown };
        }) => {
            const hit = riskDevices.filter(
                (device) => device.userId === where.userId && where.mark.in.includes(device.mark)
            );
            for (const device of hit) device.recognition = data.recognition;
            return { count: hit.length };
        }
    }
};
vi.mock("@polaris/db", () => ({ prisma, Prisma: { DbNull: null } }));
const stepUp = { possible: true, asked: [] as string[] };
vi.mock("@/lib/two-factor-policy-service", () => ({
    askSessionAgain: async (_user: string, sessionId: string) => {
        if (!stepUp.possible) return false;
        stepUp.asked.push(sessionId);
        return true;
    }
}));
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

const revoked: { breach: string }[] = [];
vi.mock("@/lib/session-guard", () => ({
    revokeStolenSession: async (_user: string, _session: string, verdict: { breach: string }) => {
        revoked.push(verdict);
    }
}));
vi.mock("@/lib/session", () => ({
    backgroundUser: async () => ({ id: "user-a" }),
    resolveSession: async () => ({
        id: "user-a",
        sessionId: "session-a",
        sessionCreatedAt: new Date()
    })
}));
vi.mock("@/lib/same-origin", () => ({ sameOrigin: () => true }));
vi.mock("@/lib/request-context", () => ({ clientUserAgentPlatform: async () => request.platform }));
vi.mock("@/lib/session-risk/extension", () => ({ attestationValid: async () => false }));

const { applyRiskReport, judgeSessionRisk, rescoreStoredSessions, resetComparedNetworksForTests } = await import("../../../src/lib/session-risk/engine");
const { rotorValue } = await import("../../../src/lib/session-risk/cookies");
const keys = await import("../../../src/lib/session-risk/keys");
const route = await import("../../../src/app/api/session/risk/route");

function row(overrides: Partial<Row> = {}): Row {
    return {
        sessionId: "session-a",
        userId: "user-a",
        issuedPlatform: "Windows",
        rotorIssued: 0,
        rotorSeen: 0,
        rotorSeenAt: null,
        rotorLostAt: null,
        keyId: null,
        pendingKeyId: null,
        provenAt: null,
        proofOverdueSince: null,
        dbscId: null,
        dbscOverdueSince: null,
        privateMode: null,
        fingerprint: null,
        addressTrail: [],
        score: 0,
        level: "low",
        reasons: [],
        deviceState: "known",
        ceilingMinutes: null,
        stepUpFactor: null,
        policyReasons: [],
        ...overrides
    };
}

const judge = (
    risk: Row,
    platform: string | null = "Windows",
    ip = "10.0.0.1",
    sessionCreatedAt = new Date()
) =>
    judgeSessionRisk({
        sessionId: "session-a",
        sessionCreatedAt,
        risk: risk as never,
        ip,
        platform,
        bindClient: true
    });

beforeEach(() => {
    rows.clear();
    marks.clear();
    riskDevices.length = 0;
    jar.clear();
    updates.length = 0;
    revoked.length = 0;
    stepUp.possible = true;
    stepUp.asked.length = 0;
    request.cookie = "";
    request.platform = "Windows";
    operators.clear();
    resetComparedNetworksForTests();
});

describe("signals that are no evidence", () => {
    const codes = () =>
        (rows.get("session-a")!.reasons as { code: string }[]).map((reason) => reason.code);
    const seenAt = (ip: string) => [{ ip, at: Date.now() - 60 * 60_000 }];

    it("does not flag a request already in flight when the first rotor was issued", async () => {
        const risk = row({ rotorIssued: 1 });
        rows.set("session-a", risk);
        expect(await judge(risk)).toBeNull();
        expect(codes()).toEqual([]);
    });

    it("does not flag a rotor left by another account on the same browser", async () => {
        request.cookie = `polaris.session_rotor=${rotorValue("session-b", 3)}`;
        const risk = row({ rotorIssued: 1, rotorSeen: 1, rotorSeenAt: new Date() });
        rows.set("session-a", risk);
        expect(await judge(risk)).toBeNull();
        expect(codes()).toEqual([]);
    });

    it.each([
        ["within one /16", "198.51.100.7", "198.51.200.9"],
        ["within one operator", "203.0.113.7", "198.51.100.9"],
        ["within one IPv6 allocation", "2001:db8:1::1", "2001:db8:ffff::2"]
    ])("does not call a move %s another network", async (_name, from, to) => {
        operators.set("203.0.113.7", "Carrier Fixture");
        operators.set("198.51.100.9", "Carrier Fixture");
        const risk = row({ addressTrail: seenAt(from) });
        rows.set("session-a", risk);
        expect(await judge(risk, "Windows", to)).toBeNull();
        expect(codes()).toEqual([]);
    });

    it("still records a move to another operator", async () => {
        operators.set("203.0.113.7", "Carrier Fixture");
        operators.set("198.51.100.9", "Another Fixture");
        const risk = row({ addressTrail: seenAt("203.0.113.7") });
        rows.set("session-a", risk);
        expect(await judge(risk, "Windows", "198.51.100.9")).toBeNull();
        expect(codes()).toEqual(["network-jump"]);
    });

    const flagged = (from: string, to: string, overrides: Partial<Row> = {}) =>
        row({
            score: 40,
            level: "elevated",
            reasons: [
                { code: "network-jump", weight: 10 },
                { code: "concurrent-use", weight: 30 }
            ],
            addressTrail: [
                { ip: from, at: Date.now() - 60_000 },
                { ip: to, at: Date.now() - 30_000 }
            ],
            ...overrides
        });

    it("clears a same-operator move across blocks without waiting for another", async () => {
        operators.set("203.0.113.7", "Carrier Fixture");
        operators.set("198.51.100.9", "Carrier Fixture");
        const risk = flagged("203.0.113.7", "198.51.100.9");
        rows.set("session-a", risk);
        expect(await judge(risk, "Windows", "198.51.100.9")).toBeNull();
        expect(codes()).toEqual([]);
    });

    it("does not call a carrier flipping between two addresses two places", async () => {
        operators.set("203.0.113.7", "Carrier Fixture");
        operators.set("198.51.100.9", "Carrier Fixture");
        const risk = row({
            addressTrail: [
                { ip: "203.0.113.7", at: Date.now() - 60_000 },
                { ip: "198.51.100.9", at: Date.now() - 30_000 }
            ]
        });
        rows.set("session-a", risk);
        expect(await judge(risk, "Windows", "203.0.113.7")).toBeNull();
        expect(codes()).toEqual([]);
    });

    it.each([
        ["does not call", 1, ["network-jump"]],
        ["calls", 0, ["concurrent-use", "network-jump"]]
    ])("%s Wi-Fi and mobile data alternating two places (token %i)", async (_n, held, expected) => {
        if (held) request.cookie = `polaris.session_rotor=${rotorValue("session-a", held)}`;
        const risk = row({
            rotorIssued: held,
            rotorSeen: held,
            rotorSeenAt: held ? new Date() : null,
            addressTrail: [
                { ip: "203.0.113.7", at: Date.now() - 60_000 },
                { ip: "198.51.100.9", at: Date.now() - 30_000 }
            ]
        });
        rows.set("session-a", risk);
        expect(await judge(risk, "Windows", "203.0.113.7")).toBeNull();
        expect(codes().sort()).toEqual(expected);
    });

    it("corrects idle sessions in one sweep, and leaves real moves", async () => {
        rows.set("session-a", flagged("198.51.100.7", "198.51.200.9"));
        rows.set("session-b", { ...flagged("203.0.113.7", "198.51.100.9"), sessionId: "session-b" });
        expect(await rescoreStoredSessions()).toEqual({ corrected: 1 });
        expect(rows.get("session-a")).toMatchObject({ score: 0, level: "low" });
        expect(rows.get("session-b")).toMatchObject({ score: 40 });
    });

    it("re-scores a stored session that was flagged by them", async () => {
        const risk = row({
            rotorIssued: 1,
            rotorSeen: 1,
            rotorSeenAt: new Date(),
            score: 30,
            level: "elevated",
            stepUpFactor: 0.5,
            policyReasons: ["elevated-risk"],
            reasons: [
                { code: "rotor-missing", weight: 20 },
                { code: "network-jump", weight: 10 }
            ],
            addressTrail: [
                { ip: "198.51.100.7", at: Date.now() - 60 * 60_000 },
                { ip: "198.51.200.9", at: Date.now() - 30 * 60_000 }
            ]
        });
        request.cookie = `polaris.session_rotor=${rotorValue("session-a", 1)}`;
        rows.set("session-a", risk);
        expect(await judge(risk, "Windows", "198.51.200.9")).toBeNull();
        expect(rows.get("session-a")).toMatchObject({ score: 0, level: "low", stepUpFactor: 1 });
        expect(codes()).toEqual([]);
    });
});

describe("judgeSessionRisk", () => {
    it("ends a session presented with an old rotor generation after a newer one was used", async () => {
        request.cookie = `polaris.session_rotor=${rotorValue("session-a", 2)}`;
        const verdict = await judge(
            row({ rotorIssued: 5, rotorSeen: 5, rotorSeenAt: new Date(Date.now() - 10 * 60_000) })
        );
        expect(verdict).toEqual(expect.objectContaining({ breach: "token-reuse" }));
    });

    it("lets the newest generation through and records a newer one", async () => {
        request.cookie = `polaris.session_rotor=${rotorValue("session-a", 6)}`;
        expect(
            await judge(row({ rotorIssued: 6, rotorSeen: 5, rotorSeenAt: new Date() }))
        ).toBeNull();
        expect(updates.some((data) => (data as { rotorSeen?: number }).rotorSeen === 6)).toBe(true);
    });

    it("does not count a rotor made for another session", async () => {
        request.cookie = `polaris.session_rotor=${rotorValue("session-b", 1)}`;
        expect(
            await judge(row({ rotorIssued: 5, rotorSeen: 5, rotorSeenAt: new Date() }))
        ).toBeNull();
    });

    it("ends a session whose hinted system changed from the one it was issued on", async () => {
        expect(await judge(row(), "macOS")).toEqual(
            expect.objectContaining({ breach: "platform" })
        );
        expect(await judge(row(), "Android")).toBeNull();
        expect(
            await judgeSessionRisk({
                sessionId: "session-a",
                sessionCreatedAt: new Date(),
                risk: row() as never,
                ip: null,
                platform: "macOS",
                bindClient: false
            })
        ).toBeNull();
    });

    it("never ends a session for soft signals alone, however many", async () => {
        const risk = row({
            rotorIssued: 3,
            rotorSeen: 0,
            rotorSeenAt: null,
            reasons: [
                { code: "private-mode", weight: 15 },
                { code: "geo-jump", weight: 25 },
                { code: "fingerprint-drift", weight: 30 },
                { code: "new-device", weight: 15 }
            ],
            addressTrail: [
                { ip: "10.0.0.1", at: Date.now() - 60_000 },
                { ip: "10.2.0.2", at: Date.now() - 30_000 }
            ]
        });
        // No rotor cookie on a browser that never showed one (soft), and back to
        // the first address (two places at once).
        expect(await judge(risk, "Windows", "10.0.0.1")).toBeNull();
    });

    it("only unbinds, never asks or ends, a session that stops sending the rotor its browser already showed", async () => {
        const risk = row({ rotorIssued: 4, rotorSeen: 4, rotorSeenAt: new Date() });
        rows.set("session-a", risk);
        expect(await judge(risk)).toBeNull();
        expect(revoked).toEqual([]);
        expect(stepUp.asked).toEqual([]);
        expect(rows.get("session-a")?.rotorSeen).toBe(4);
        expect(rows.get("session-a")?.rotorSeenAt).toBeInstanceOf(Date);
        expect(rows.get("session-a")?.rotorLostAt).toBeInstanceOf(Date);
        // Never issued again from the start: a value from before stays spent.
        expect(rows.get("session-a")?.rotorIssued).toBe(4);
    });

    it("unbinds a lost rotor only once until a new generation is shown", async () => {
        const risk = row({ rotorIssued: 4, rotorSeen: 4, rotorSeenAt: new Date() });
        rows.set("session-a", risk);
        expect(await judge(risk)).toBeNull();
        const unbinds = () =>
            updates.filter((data) => (data as Record<string, unknown>).rotorLostAt instanceof Date)
                .length;
        expect(unbinds()).toBe(1);
        expect(await judge(rows.get("session-a") as Row)).toBeNull();
        expect(unbinds()).toBe(1);
        expect(stepUp.asked).toEqual([]);
        expect(revoked).toEqual([]);
    });

    it("gives the previous generation the rotation's grace after the rotor was lost, then refuses it", async () => {
        const risk = row({
            rotorIssued: 4,
            rotorSeen: 4,
            rotorSeenAt: new Date(Date.now() - 10 * 60_000)
        });
        rows.set("session-a", risk);
        expect(await judge(risk)).toBeNull();
        request.cookie = `polaris.session_rotor=${rotorValue("session-a", 3)}`;
        expect(await judge(rows.get("session-a") as Row)).toBeNull();
        expect(revoked).toEqual([]);
        (rows.get("session-a") as Row).rotorLostAt = new Date(Date.now() - 3 * 60_000);
        expect(await judge(rows.get("session-a") as Row)).toBe("stale");
        expect(revoked).toEqual([]);
    });

    it("refuses a phone's request stalled across a network change instead of ending the session", async () => {
        request.cookie = `polaris.session_rotor=${rotorValue("session-a", 32)}`;
        const verdict = await judge(
            row({ rotorIssued: 33, rotorSeen: 33, rotorSeenAt: new Date(Date.now() - 5 * 60_000) })
        );
        expect(verdict).toBe("stale");
        expect(revoked).toEqual([]);
    });

    it("still ends a session shown a generation older than the newest after the rotor was lost", async () => {
        const risk = row({ rotorIssued: 4, rotorSeen: 4, rotorSeenAt: new Date() });
        rows.set("session-a", risk);
        expect(await judge(risk)).toBeNull();
        request.cookie = `polaris.session_rotor=${rotorValue("session-a", 2)}`;
        expect(await judge(rows.get("session-a") as Row)).toEqual(
            expect.objectContaining({ breach: "token-reuse" })
        );
        request.cookie = `polaris.session_rotor=${rotorValue("session-a", 4)}`;
        expect(await judge(rows.get("session-a") as Row)).toBeNull();
    });

    it("unbinds a cookie used without its rotor while the owner keeps proving", async () => {
        const risk = row({ rotorIssued: 4, rotorSeen: 4, rotorSeenAt: new Date() });
        rows.set("session-a", risk);
        request.cookie = `polaris.session_rotor=${rotorValue("session-a", 4)}`;
        expect(await judge(risk)).toBeNull();
        request.cookie = "";
        expect(await judge(rows.get("session-a") as Row)).toBeNull();
        expect(rows.get("session-a")?.rotorLostAt).toBeInstanceOf(Date);
        expect(stepUp.asked).toEqual([]);
    });

    it("leaves a rotor newer than any issued (a restored database) a soft signal", async () => {
        request.cookie = `polaris.session_rotor=${rotorValue("session-a", 9)}`;
        const risk = row({ rotorIssued: 4, rotorSeen: 4, rotorSeenAt: new Date() });
        rows.set("session-a", risk);
        expect(await judge(risk)).toBeNull();
        expect(stepUp.asked).toEqual([]);
    });

    it("never shortens a session when signals noticed in use pile up", async () => {
        const opened = new Date(Date.now() - 10 * 24 * 60 * 60_000);
        const risk = row({
            rotorIssued: 3,
            rotorSeen: 0,
            rotorSeenAt: null,
            reasons: [
                { code: "network-jump", weight: 10 },
                { code: "geo-jump", weight: 25 }
            ],
            addressTrail: [
                { ip: "10.0.0.1", at: Date.now() - 60_000 },
                { ip: "10.2.0.2", at: Date.now() - 30_000 }
            ]
        });
        rows.set("session-a", risk);
        expect(await judge(risk, "Windows", "10.0.0.1", opened)).toBeNull();
        const written = updates.find((data) => "ceilingMinutes" in (data as object)) as {
            ceilingMinutes: number | null;
            stepUpFactor: number;
            level: string;
        };
        expect(written.level).toBe("high");
        expect(written.stepUpFactor).toBe(0.25);
        expect(written.ceilingMinutes).toBeNull();
    });

    const inUse = [
        { code: "new-device", weight: 15 },
        { code: "fingerprint-drift", weight: 10 },
        { code: "rotor-missing", weight: 20 },
        { code: "network-jump", weight: 10 }
    ];

    it("keeps a new device's own length when its line changes address and back", async () => {
        const week = 7 * 24 * 60;
        const risk = row({
            deviceState: "new",
            ceilingMinutes: week,
            level: "elevated",
            reasons: inUse,
            policyReasons: ["new-device", "elevated-risk"],
            addressTrail: [
                { ip: "10.0.0.1", at: Date.now() - 60_000 },
                { ip: "10.2.0.2", at: Date.now() - 30_000 }
            ]
        });
        rows.set("session-a", risk);
        const opened = new Date(Date.now() - 20 * 60 * 60_000);
        expect(await judge(risk, "Windows", "10.0.0.1", opened)).toBeNull();
        expect(rows.get("session-a")).toMatchObject({ level: "high", ceilingMinutes: week });
    });

    it("gives back the length a session lost to signals noticed in use, once", async () => {
        const day = 24 * 60;
        const opened = new Date(Date.now() - 2 * day * 60_000);
        const risk = row({
            ceilingMinutes: 2 * day + 30,
            level: "high",
            reasons: [...inUse.slice(1), { code: "concurrent-use", weight: 30 }],
            policyReasons: ["high-risk"],
            addressTrail: [{ ip: "10.0.0.1", at: Date.now() }]
        });
        rows.set("session-a", risk);
        expect(await judge(risk, "Windows", "10.0.0.1", opened)).toBeNull();
        const lifted = rows.get("session-a") as Row;
        expect(lifted.ceilingMinutes).toBeNull();
        updates.length = 0;
        expect(await judge(lifted, "Windows", "10.0.0.1", opened)).toBeNull();
        expect(updates.some((data) => "ceilingMinutes" in (data as object))).toBe(false);
    });

    it("leaves a length the sign-in itself set", async () => {
        const risk = row({
            deviceState: "flagged",
            ceilingMinutes: 24 * 60,
            level: "high",
            reasons: [
                { code: "flagged-device", weight: 40 },
                { code: "geo-jump", weight: 25 },
                { code: "network-jump", weight: 10 }
            ],
            policyReasons: ["high-risk", "flagged-device"],
            addressTrail: [{ ip: "10.0.0.1", at: Date.now() }]
        });
        rows.set("session-a", risk);
        expect(await judge(risk)).toBeNull();
        expect(updates.some((data) => "ceilingMinutes" in (data as object))).toBe(false);
    });

    const lapsed = () =>
        row({
            keyId: "k",
            provenAt: new Date(Date.now() - 3 * 60 * 60_000),
            proofOverdueSince: new Date(Date.now() - 20 * 60_000)
        });

    it("unbinds a bound session used without its device key, never asks or ends it", async () => {
        const risk = lapsed();
        rows.set("session-a", risk);
        expect(await judge(risk)).toBeNull();
        expect(stepUp.asked).toEqual([]);
        expect(rows.get("session-a")?.keyId).toBeNull();
        expect(JSON.stringify(rows.get("session-a")?.reasons)).toContain("device-key-lost");
    });

    it("only unbinds such a session when there is no second step to ask", async () => {
        stepUp.possible = false;
        const risk = lapsed();
        rows.set("session-a", risk);
        expect(await judge(risk)).toBeNull();
        expect(rows.get("session-a")?.keyId).toBeNull();
    });

    it("only unbinds, never asks or ends, a DBSC session whose browser stopped refreshing its cookie", async () => {
        const risk = row({ dbscId: "d", dbscOverdueSince: new Date(Date.now() - 20 * 60_000) });
        rows.set("session-a", risk);
        expect(await judge(risk)).toBeNull();
        expect(stepUp.asked).toEqual([]);
        expect(rows.get("session-a")?.dbscId).toBeNull();
    });
});

describe("POST /api/session/risk", () => {
    const keyId = "A".repeat(43);
    const proofRequest = (body: Record<string, unknown>) =>
        new Request("https://polaris.test/api/session/risk", {
            method: "POST",
            headers: { origin: "https://polaris.test", "content-type": "application/json" },
            body: JSON.stringify({
                proof: null,
                keyMissing: false,
                capable: true,
                privateMode: null,
                fingerprint: {},
                extension: null,
                ...body
            })
        });
    const signatureBy = (key: string, challenge: string, user = "user-a") =>
        createHmac("sha512", keys.deviceSecret(user, key))
            .update(keys.proofMessage(challenge))
            .digest("base64url");

    it("ends the session when the bound device key answers wrongly", async () => {
        rows.set("session-a", row({ keyId }));
        const challenge = keys.issueChallenge("session-a", "proof");
        const response = await route.POST(
            proofRequest({
                challenge,
                proof: { keyId, signature: signatureBy("B".repeat(43), challenge) }
            })
        );
        expect(response.status).toBe(401);
        expect(revoked).toEqual([expect.objectContaining({ breach: "device-key" })]);
    });

    it("ends the session when another key id is presented with a signature it did not make", async () => {
        rows.set("session-a", row({ keyId }));
        const challenge = keys.issueChallenge("session-a", "proof");
        const other = "C".repeat(43);
        await route.POST(
            proofRequest({
                challenge,
                proof: { keyId: other, signature: signatureBy(other, challenge, "user-b") }
            })
        );
        expect(revoked[0]?.breach).toBe("device-key");
    });

    it("never ends a session for a key this account was handed that lost the race to bind", async () => {
        rows.set(
            "session-a",
            row({
                keyId,
                rotorIssued: 1,
                rotorSeen: 1,
                rotorSeenAt: new Date(Date.now() - 10 * 60_000)
            })
        );
        const challenge = keys.issueChallenge("session-a", "proof");
        const other = "C".repeat(43);
        const response = await route.POST(
            proofRequest({
                challenge,
                proof: { keyId: other, signature: signatureBy(other, challenge) }
            })
        );
        expect(response.status).toBe(200);
        expect(revoked).toEqual([]);
        expect(rows.get("session-a")?.keyId).toBe(keyId);
        expect(rows.get("session-a")?.provenAt).toBeNull();
        expect(rows.get("session-a")?.rotorIssued).toBe(1);
    });

    it("lets two tabs enrolling one unbound session together bind one key and end nothing", async () => {
        rows.set("session-a", row());
        const challengeA = keys.issueChallenge("session-a", "proof");
        const challengeB = keys.issueChallenge("session-a", "proof");
        const tabA = (await (await route.POST(proofRequest({ challenge: challengeA }))).json()) as {
            enroll: { keyId: string; key: string };
        };
        const tabB = (await (await route.POST(proofRequest({ challenge: challengeB }))).json()) as {
            enroll: { keyId: string; key: string };
        };
        const sign = (key: string, challenge: string) =>
            createHmac("sha512", Buffer.from(key, "base64url"))
                .update(keys.proofMessage(challenge))
                .digest("base64url");
        await route.POST(
            proofRequest({
                challenge: challengeB,
                proof: { keyId: tabB.enroll.keyId, signature: sign(tabB.enroll.key, challengeB) }
            })
        );
        const late = await route.POST(
            proofRequest({
                challenge: challengeA,
                proof: { keyId: tabA.enroll.keyId, signature: sign(tabA.enroll.key, challengeA) }
            })
        );
        expect(late.status).toBe(200);
        expect(revoked).toEqual([]);
        expect(rows.get("session-a")?.keyId).toBe(tabB.enroll.keyId);
    });

    it("offers no key to enroll once another tab bound the session", async () => {
        const stale = row();
        rows.set("session-a", row({ keyId }));
        const original = prisma.sessionRisk.findUnique;
        let reads = 0;
        prisma.sessionRisk.findUnique = async (args) => (reads++ === 0 ? stale : original(args));
        try {
            const answer = (await (
                await route.POST(
                    proofRequest({ challenge: keys.issueChallenge("session-a", "proof") })
                )
            ).json()) as { enroll: unknown };
            expect(answer.enroll).toBeNull();
            expect(rows.get("session-a")?.pendingKeyId).toBeNull();
        } finally {
            prisma.sessionRisk.findUnique = original;
        }
    });

    it("never ends or asks a session whose key the browser wiped: it enrolls a new key", async () => {
        // Seven days unused: the browser cleared the script storage holding the
        // key, the HttpOnly session cookie survived.
        rows.set(
            "session-a",
            row({ keyId, provenAt: new Date(Date.now() - 8 * 24 * 60 * 60_000) })
        );
        const challenge = keys.issueChallenge("session-a", "proof");
        const response = await route.POST(proofRequest({ challenge, keyMissing: true }));
        expect(response.status).toBe(200);
        const answer = (await response.json()) as { askAgain: boolean; enroll: unknown };
        expect(revoked).toEqual([]);
        expect(answer.askAgain).toBe(false);
        expect(stepUp.asked).toEqual([]);
        expect(rows.get("session-a")?.keyId).toBeNull();
        expect(JSON.stringify(rows.get("session-a")?.reasons)).toContain("device-key-lost");

        // The next proof enrolls and binds a new key.
        const next = keys.issueChallenge("session-a", "proof");
        const offered = (await (await route.POST(proofRequest({ challenge: next }))).json()) as {
            enroll: { keyId: string; key: string };
        };
        expect(offered.enroll.keyId).not.toBe(keyId);
        const signature = createHmac("sha512", Buffer.from(offered.enroll.key, "base64url"))
            .update(keys.proofMessage(next))
            .digest("base64url");
        await route.POST(
            proofRequest({ challenge: next, proof: { keyId: offered.enroll.keyId, signature } })
        );
        expect(rows.get("session-a")?.keyId).toBe(offered.enroll.keyId);
        expect(revoked).toEqual([]);
    });

    it("enrolls a new key at once when the account has no second step to ask", async () => {
        stepUp.possible = false;
        rows.set("session-a", row({ keyId }));
        const challenge = keys.issueChallenge("session-a", "proof");
        const answer = (await (
            await route.POST(proofRequest({ challenge, keyMissing: true }))
        ).json()) as {
            askAgain: boolean;
            enroll: { keyId: string } | null;
        };
        expect(revoked).toEqual([]);
        expect(answer.askAgain).toBe(false);
        expect(answer.enroll?.keyId).toMatch(/^[A-Za-z0-9_-]{43}$/);
    });

    it("proves the session with the right key and hands out a new rotor generation", async () => {
        rows.set(
            "session-a",
            row({
                keyId,
                rotorIssued: 1,
                rotorSeen: 1,
                rotorSeenAt: new Date(Date.now() - 10 * 60_000)
            })
        );
        const challenge = keys.issueChallenge("session-a", "proof");
        const response = await route.POST(
            proofRequest({ challenge, proof: { keyId, signature: signatureBy(keyId, challenge) } })
        );
        expect(response.status).toBe(200);
        expect(revoked).toEqual([]);
        expect(rows.get("session-a")?.provenAt).toBeInstanceOf(Date);
        expect(rows.get("session-a")?.rotorIssued).toBe(2);
        expect(jar.get("polaris.session_rotor")).toBe(rotorValue("session-a", 2));
    });

    it("offers an unbound session a key, and binds it only once the browser proves it holds it", async () => {
        rows.set("session-a", row());
        const challenge = keys.issueChallenge("session-a", "proof");
        const first = (await (await route.POST(proofRequest({ challenge }))).json()) as {
            enroll: { keyId: string; key: string };
        };
        expect(first.enroll.keyId).toMatch(/^[A-Za-z0-9_-]{43}$/);
        expect(rows.get("session-a")?.keyId).toBeNull();
        const signature = createHmac("sha512", Buffer.from(first.enroll.key, "base64url"))
            .update(keys.proofMessage(challenge))
            .digest("base64url");
        await route.POST(
            proofRequest({ challenge, proof: { keyId: first.enroll.keyId, signature } })
        );
        expect(rows.get("session-a")?.keyId).toBe(first.enroll.keyId);
    });

    it("hands tabs proving together the same rotor generation", async () => {
        rows.set(
            "session-a",
            row({ rotorIssued: 4, rotorSeen: 4, rotorSeenAt: new Date(Date.now() - 10 * 60_000) })
        );
        const first = keys.issueChallenge("session-a", "proof");
        await route.POST(proofRequest({ challenge: first, capable: false }));
        expect(jar.get("polaris.session_rotor")).toBe(rotorValue("session-a", 5));
        jar.clear();
        await route.POST(
            proofRequest({ challenge: keys.issueChallenge("session-a", "proof"), capable: false })
        );
        expect(jar.get("polaris.session_rotor")).toBe(rotorValue("session-a", 5));
        expect(rows.get("session-a")?.rotorIssued).toBe(5);
    });

    it("gives a bound session no new rotor generation from a call its key did not answer", async () => {
        rows.set(
            "session-a",
            row({
                keyId,
                rotorIssued: 2,
                rotorSeen: 2,
                rotorSeenAt: new Date(Date.now() - 10 * 60_000)
            })
        );
        const response = await route.POST(
            proofRequest({ challenge: keys.issueChallenge("session-a", "proof") })
        );
        expect(response.status).toBe(200);
        expect(rows.get("session-a")?.rotorIssued).toBe(2);
        expect(jar.get("polaris.session_rotor")).toBeUndefined();
    });

    it("gives a session opened before the engine no absolute ceiling", async () => {
        rows.set("session-a", row());
        await route.POST(
            proofRequest({ challenge: keys.issueChallenge("session-a", "proof"), capable: false })
        );
        expect(rows.get("session-a")?.ceilingMinutes).toBeNull();
    });

    it("refuses a challenge from another session", async () => {
        rows.set("session-a", row({ keyId }));
        const response = await route.POST(
            proofRequest({ challenge: keys.issueChallenge("session-b", "proof"), keyMissing: true })
        );
        expect(response.status).toBe(409);
        expect(revoked).toEqual([]);
    });
});

describe("applyRiskReport hardware recognition", () => {
    const hardware = {
        gpu: "d-gpu",
        fonts: "d-fonts",
        screen: "d-screen",
        cores: "d-cores",
        memory: "d-memory",
        timezone: "d-timezone",
        platform: "d-platform",
        touch: "d-touch",
        media: "d-media"
    };
    const report = {
        privateMode: null,
        fingerprint: {},
        recognition: hardware,
        extensionAttested: false
    };
    const recordedFor = (sessionId: string, userId: string, browserMark: string) => {
        rows.set(sessionId, row({ sessionId, userId }));
        marks.set(sessionId, { browserMark, machineMark: null });
        riskDevices.push({ userId, mark: browserMark, recognition: null });
        return applyRiskReport(sessionId, new Date(), report);
    };
    const recorded = (sessionId: string) =>
        rows.get(sessionId) as unknown as {
            recognition: Record<string, string>;
            recognitionScore: number;
            recognizedMark: string | null;
        };

    it("names another device of the account whose hardware reads the same", async () => {
        await recordedFor("session-desk", "user-a", "mark-desk");
        await recordedFor("session-a", "user-a", "mark-laptop");
        expect(recorded("session-a").recognizedMark).toBe("mark-desk");
        expect(recorded("session-a").recognitionScore).toBe(100);
    });

    it("never names the session's own device", async () => {
        await recordedFor("session-a", "user-a", "mark-desk");
        await applyRiskReport("session-a", new Date(), report);
        expect(recorded("session-a").recognizedMark).toBeNull();
        expect(recorded("session-a").recognitionScore).toBe(0);
    });

    it("stores digests that match nothing in another account", async () => {
        await recordedFor("session-desk", "user-b", "mark-desk");
        await recordedFor("session-a", "user-a", "mark-laptop");
        expect(recorded("session-a").recognizedMark).toBeNull();
        const mine = recorded("session-a").recognition;
        const theirs = recorded("session-desk").recognition;
        expect(Object.keys(mine).sort()).toEqual(Object.keys(hardware).sort());
        for (const part of Object.keys(hardware)) {
            expect(mine[part]).not.toBe(theirs[part]);
            expect(mine[part]).not.toBe(hardware[part as keyof typeof hardware]);
        }
    });
});
