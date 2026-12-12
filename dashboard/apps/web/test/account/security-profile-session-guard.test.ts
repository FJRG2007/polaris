/**
 * A security profile, at the session guard: a session opened once the profile
 * was in force is held to it - its lifetime ceiling, and a second factor before
 * anything is served - while a session already open when the profile was chosen
 * keeps working exactly as before. Turning a profile on never signs anybody out
 * and never holds an open session on a step it did not sign in to.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const HOME = "198.51.100.10";
const NODE_EXIT = "203.0.113.50";
const HOUR = 60 * 60 * 1000;

const db = vi.hoisted(() => ({
    user: { findUnique: vi.fn() },
    sessionState: { findUnique: vi.fn(), create: vi.fn(), update: vi.fn(), updateMany: vi.fn(), findFirst: vi.fn() },
    session: { deleteMany: vi.fn(), findUnique: vi.fn(async () => ({ token: "token", userId: "user" })) },
    blockedDevice: { findUnique: vi.fn(async () => null) },
    rateLimitCounter: { create: vi.fn(), deleteMany: vi.fn() }
}));
const world = vi.hoisted(() => ({
    ip: "",
    own: false,
    profile: null as { level: "basic" | "reinforced" | "maximum"; since: Date } | null
}));
const rules = vi.hoisted(() => ({
    listAccountRules: vi.fn(async () => []),
    evaluateAccountRequest: vi.fn(async () => ({
        action: "allow",
        source: null,
        ruleName: null,
        country: null,
        vpnExcused: [],
        ownVpnExcused: []
    }))
}));
const ownExit = vi.hoisted(() => ({ onOwnVpn: vi.fn(async (_user: string, ip: string | null | undefined) => world.own && ip === NODE_EXIT) }));
const audit = vi.hoisted(() => ({ recordAudit: vi.fn() }));
const breach = vi.hoisted(() => ({ notifySessionCompromised: vi.fn() }));

vi.mock("@polaris/db", () => ({ prisma: db }));
vi.mock("@/lib/audit-service", () => audit);
vi.mock("@/lib/ended-sessions", () => ({ recordEndedSession: vi.fn(async () => undefined) }));
vi.mock("@/lib/session-device", () => ({
    sessionClient: vi.fn(() => ({ label: "Chrome on Windows", os: "Windows", browser: "Chrome", claimedOs: null, claimedBrowser: null }))
}));
vi.mock("@/lib/session-client-version", () => ({ followClientVersion: vi.fn() }));
vi.mock("@/lib/account-lifecycle", () => ({ restoreAccount: vi.fn() }));
vi.mock("@/lib/notifications/session-breach", () => breach);
vi.mock("@/lib/notifications/dispatch", () => ({ notify: vi.fn() }));
vi.mock("@/lib/session-directory", () => ({ describeOrigin: vi.fn(() => "Chrome on Windows") }));
vi.mock("@/lib/notifications/notice-words", () => ({ wordsFor: vi.fn(async () => (key: string) => key) }));
vi.mock("@/lib/account-rules", () => rules);
vi.mock("@/lib/vpn/own-exit", () => ownExit);
vi.mock("@/lib/security-profile", () => ({ securityProfileOf: vi.fn(async () => world.profile) }));
vi.mock("@/lib/instance-security", () => ({
    getInstanceSecurity: vi.fn(async () => ({ requireSecondFactor: false, requireLoginApproval: false })),
    owesPhishingResistantSignIn: vi.fn(async () => false),
    owesPhone: vi.fn(async () => false)
}));
vi.mock("@/lib/notifications/session-events", () => ({ notifySessionOpened: vi.fn(), notifySessionsClosed: vi.fn() }));
vi.mock("@/lib/two-factor-policy-service", () => ({
    beginSignInStepUp: vi.fn(async () => ({ stepUp: null, country: null })),
    STEP_UP_PATH: "/oauth/step-up"
}));
vi.mock("@polaris/auth", () => ({
    consumeSessionRotation: vi.fn(async () => false),
    rememberAccountDevice: vi.fn(),
    resolveSignInRules: vi.fn(async () => ({})),
    resolveEnforcedRules: vi.fn(async () => ({ allowedCidrs: [], allowedCountries: [], allowedContinents: [] })),
    takeSignInRecord: vi.fn(async () => ({ method: "password", secondFactor: null, authorizedBy: null }))
}));
vi.mock("next/headers", () => ({ headers: async () => ({ get: () => null }) }));
vi.mock("@/lib/request-context", () => ({
    clientHost: vi.fn(async () => "polaris.example.com"),
    clientIp: vi.fn(async () => world.ip),
    clientUserAgent: vi.fn(async () => "Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/140.0"),
    clientUserAgentBrands: vi.fn(async () => null),
    clientUserAgentPlatform: vi.fn(async () => null)
}));

import { guardSession } from "@/lib/session-guard";

function account() {
    return {
        bannedAt: null,
        disabledAt: null,
        deletionRequestedAt: null,
        twoFactorEnabled: false,
        isAdmin: false,
        passwordChangeRequired: false,
        phones: [],
        security: {
            idleLockMinutes: 0,
            sessionMaxMinutes: 0,
            requireLoginApproval: false,
            pinHash: null,
            bindSessionsToClient: false,
            pinSessionsToAddress: "off",
            lockdownAt: null
        }
    };
}

function session(ip: string, vpnExitIp: string | null = null) {
    return {
        sessionId: "s1",
        userId: "user-1",
        ip,
        vpnExitIp,
        country: "ES",
        userAgent: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/140.0",
        userAgentBrands: null,
        userAgentPlatform: null,
        pinToAddress: null,
        deviceKey: null,
        deviceName: null,
        host: "polaris.example.com",
        approval: "approved",
        stepUp: null,
        lockedAt: null,
        lastSeenAt: new Date()
    };
}

beforeEach(() => {
    vi.clearAllMocks();
    world.own = false;
    world.profile = null;
    world.ip = HOME;
    db.user.findUnique.mockResolvedValue(account());
    db.sessionState.findUnique.mockResolvedValue(session(HOME));
    db.sessionState.update.mockResolvedValue({});
    db.sessionState.create.mockResolvedValue({});
    db.session.deleteMany.mockResolvedValue({ count: 1 });
    db.sessionState.updateMany.mockResolvedValue({ count: 1 });
    db.sessionState.findFirst.mockResolvedValue(null);
    db.rateLimitCounter.deleteMany.mockResolvedValue({ count: 0 });
});


const chosen = new Date(Date.now() - 48 * HOUR);
const before = new Date(chosen.getTime() - HOUR);

function opened(at: Date) {
    return { userId: "user-1", sessionId: "s1", sessionCreatedAt: at };
}

describe("a session opened before the profile was chosen", () => {
    it("keeps working under Maximum, with no factor and well past twelve hours", async () => {
        world.profile = { level: "maximum", since: chosen };
        const verdict = await guardSession(opened(before));
        expect(verdict.ok).toBe(true);
        expect(db.session.deleteMany).not.toHaveBeenCalled();
    });
});

describe("a session opened under the profile", () => {
    it("is asked to arm a second factor before anything is served", async () => {
        world.profile = { level: "basic", since: chosen };
        const verdict = await guardSession(opened(new Date(Date.now() - HOUR)));
        expect(verdict).toEqual({ ok: false, redirect: "/oauth/enroll" });
        expect(db.session.deleteMany).not.toHaveBeenCalled();
    });

    it("is served once the account carries a factor", async () => {
        world.profile = { level: "basic", since: chosen };
        db.user.findUnique.mockResolvedValue({ ...account(), twoFactorEnabled: true });
        expect((await guardSession(opened(new Date(Date.now() - HOUR)))).ok).toBe(true);
    });

    it("ends once it outlives Maximum's twelve hours, and signs in again", async () => {
        world.profile = { level: "maximum", since: chosen };
        db.user.findUnique.mockResolvedValue({ ...account(), twoFactorEnabled: true });
        const verdict = await guardSession(opened(new Date(Date.now() - 13 * HOUR)));
        expect(verdict).toEqual({ ok: false, redirect: "/oauth/login?expired=1" });
        expect(db.session.deleteMany).toHaveBeenCalledWith({ where: { id: "s1" } });
    });

    it("is not cut short under Reinforced inside its seven days", async () => {
        world.profile = { level: "reinforced", since: chosen };
        db.user.findUnique.mockResolvedValue({ ...account(), twoFactorEnabled: true });
        expect((await guardSession(opened(new Date(Date.now() - 13 * HOUR)))).ok).toBe(true);
    });
});

describe("no profile", () => {
    it("behaves exactly as before", async () => {
        expect((await guardSession(opened(new Date(Date.now() - 400 * HOUR)))).ok).toBe(true);
    });
});
