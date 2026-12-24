/**
 * Turning on Polaris's own VPN must not sign its own user out. The session guard
 * asks `onOwnVpn` (the server's own node and peer records) when the address
 * moves; when it says yes, the address pin stays held to the address outside the
 * tunnel and the rules are told so. When it says no - somebody else's tunnel, a
 * stale one, a Tor exit, any address merely claiming to be a VPN - everything
 * behaves exactly as before.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const HOME = "198.51.100.10";
const NODE_EXIT = "203.0.113.50";
const ELSEWHERE = "192.0.2.77";

const db = vi.hoisted(() => ({
    user: { findUnique: vi.fn() },
    sessionState: { findUnique: vi.fn(), create: vi.fn(), update: vi.fn(), updateMany: vi.fn(), findFirst: vi.fn() },
    session: { deleteMany: vi.fn(), findUnique: vi.fn(async () => ({ token: "token", userId: "user" })) },
    blockedDevice: { findUnique: vi.fn(async () => null) },
    rateLimitCounter: { create: vi.fn(), deleteMany: vi.fn() }
}));
const world = vi.hoisted(() => ({ ip: "", own: false }));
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
// No security profile: the guard behaves as it did before profiles existed.
vi.mock("@/lib/security-profile", () => ({ securityProfileOf: async () => null }));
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

const input = { userId: "user-1", sessionId: "s1", sessionCreatedAt: new Date() };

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
            // Every session tied to its address: the strictest setting, where a
            // move used to read as a stolen session.
            pinSessionsToAddress: "all",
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

/** What the session guard wrote over the session's address, if anything. */
function writtenAddress() {
    const call = db.sessionState.update.mock.calls.find(([arg]) => "vpnExitIp" in (arg.data ?? {}));
    return call ? { ip: call[0].data.ip, vpnExitIp: call[0].data.vpnExitIp } : null;
}

beforeEach(() => {
    vi.clearAllMocks();
    world.own = false;
    db.user.findUnique.mockResolvedValue(account());
    db.sessionState.update.mockResolvedValue({});
    db.sessionState.create.mockResolvedValue({});
    db.session.deleteMany.mockResolvedValue({ count: 1 });
    db.sessionState.updateMany.mockResolvedValue({ count: 1 });
    db.sessionState.findFirst.mockResolvedValue(null);
    db.rateLimitCounter.deleteMany.mockResolvedValue({ count: 0 });
});

describe("a signed-in session that turns on Polaris's own VPN", () => {
    it("is not signed out by the address pin, and keeps its outside address", async () => {
        world.own = true;
        world.ip = NODE_EXIT;
        db.sessionState.findUnique.mockResolvedValue(session(HOME));
        const verdict = await guardSession(input);
        expect(verdict.ok).toBe(true);
        expect(breach.notifySessionCompromised).not.toHaveBeenCalled();
        expect(writtenAddress()).toEqual({ ip: HOME, vpnExitIp: NODE_EXIT });
    });

    it("tells the rules it is on the account's own VPN", async () => {
        world.own = true;
        world.ip = NODE_EXIT;
        db.sessionState.findUnique.mockResolvedValue(session(HOME));
        await guardSession(input);
        const call = rules.evaluateAccountRequest.mock.calls[0] as unknown[];
        expect(call[1]).toBe(NODE_EXIT);
        expect(call[5]).toBe(true);
    });

    it("an administrator's limit still signs it out", async () => {
        world.own = true;
        world.ip = NODE_EXIT;
        db.sessionState.findUnique.mockResolvedValue(session(HOME));
        rules.evaluateAccountRequest.mockResolvedValueOnce({
            action: "block",
            source: "enforced",
            ruleName: null,
            country: null,
            vpnExcused: [],
            ownVpnExcused: []
        });
        expect(await guardSession(input)).toEqual({ ok: false, redirect: "/oauth/login?blocked=1" });
    });

    it("records which rules stood aside, once per exit", async () => {
        world.own = true;
        world.ip = NODE_EXIT;
        db.sessionState.findUnique.mockResolvedValue(session(HOME));
        rules.evaluateAccountRequest.mockResolvedValueOnce({
            action: "allow",
            source: null,
            ruleName: null,
            country: "DE",
            vpnExcused: [],
            ownVpnExcused: ["Only Spain"]
        });
        await guardSession(input);
        const entry = audit.recordAudit.mock.calls.find(([arg]) => arg.action === "account.signin.own-vpn-allowed");
        expect(entry?.[0].metadata).toMatchObject({ rules: ["Only Spain"], ip: NODE_EXIT });
    });

    it("on the same exit is not judged again until the periodic pass", async () => {
        world.own = true;
        world.ip = NODE_EXIT;
        db.sessionState.findUnique.mockResolvedValue(session(HOME, NODE_EXIT));
        expect((await guardSession(input)).ok).toBe(true);
        expect(rules.evaluateAccountRequest).not.toHaveBeenCalled();
    });

    it("turning the VPN off is no move at all", async () => {
        world.own = false;
        world.ip = HOME;
        db.sessionState.findUnique.mockResolvedValue(session(HOME, NODE_EXIT));
        expect((await guardSession(input)).ok).toBe(true);
        expect(breach.notifySessionCompromised).not.toHaveBeenCalled();
        expect(rules.evaluateAccountRequest).not.toHaveBeenCalled();
        expect(writtenAddress()).toEqual({ ip: HOME, vpnExitIp: null });
    });
});

describe("what does not count as the account's own VPN", () => {
    it("the node's exit without a live tunnel of this account is a move like any other", async () => {
        world.own = false;
        world.ip = NODE_EXIT;
        db.sessionState.findUnique.mockResolvedValue(session(HOME));
        expect(await guardSession(input)).toEqual({ ok: false, redirect: "/oauth/login?compromised=1" });
        expect(breach.notifySessionCompromised).toHaveBeenCalled();
    });

    it("somebody using the cookie from a third place while the owner is on the VPN is still caught", async () => {
        world.own = true;
        world.ip = ELSEWHERE;
        db.sessionState.findUnique.mockResolvedValue(session(HOME, NODE_EXIT));
        expect(await guardSession(input)).toEqual({ ok: false, redirect: "/oauth/login?compromised=1" });
    });

    it("an address that is not the node's never asks the rules to excuse it", async () => {
        world.own = false;
        world.ip = ELSEWHERE;
        db.user.findUnique.mockResolvedValue({ ...account(), security: { ...account().security, pinSessionsToAddress: "off" } });
        db.sessionState.findUnique.mockResolvedValue(session(HOME));
        await guardSession(input);
        expect((rules.evaluateAccountRequest.mock.calls[0] as unknown[])[5]).toBe(false);
        expect(writtenAddress()).toEqual({ ip: ELSEWHERE, vpnExitIp: null });
    });
});

describe("a session opened on Polaris's own VPN", () => {
    it("is recorded on the exit", async () => {
        world.own = true;
        world.ip = NODE_EXIT;
        db.sessionState.findUnique.mockResolvedValue(null);
        await guardSession(input);
        expect(db.sessionState.create.mock.calls[0]![0].data).toMatchObject({ ip: NODE_EXIT, vpnExitIp: NODE_EXIT });
        expect((rules.evaluateAccountRequest.mock.calls[0] as unknown[])[5]).toBe(true);
    });

    it("takes the first address outside the tunnel as its own, judged by the rules", async () => {
        world.own = false;
        world.ip = HOME;
        db.sessionState.findUnique.mockResolvedValue(session(NODE_EXIT, NODE_EXIT));
        expect((await guardSession(input)).ok).toBe(true);
        expect((rules.evaluateAccountRequest.mock.calls[0] as unknown[])[5]).toBe(false);
        expect(writtenAddress()).toEqual({ ip: HOME, vpnExitIp: null });
    });
});
