/**
 * BUG-0300: a session Polaris ends on a request whose redirect never reaches the
 * address bar - a poll from a tab left open after a VPN moved its address - used
 * to leave the sign-in page with nothing to say, and the account gone from its
 * chooser. The guard now records why, keyed by the dead session's token, and the
 * sign-in page finds that record through the cookies the browser kept.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const db = vi.hoisted(() => ({
    user: { findUnique: vi.fn() },
    sessionState: { findUnique: vi.fn(), create: vi.fn(), update: vi.fn(), updateMany: vi.fn(), findFirst: vi.fn() },
    session: { findUnique: vi.fn(), deleteMany: vi.fn() },
    endedSession: { upsert: vi.fn(), deleteMany: vi.fn(), findMany: vi.fn(), findFirst: vi.fn() }
}));
const rules = vi.hoisted(() => ({
    evaluateAccountRequest: vi.fn(async () => ({ action: "allow", source: null, ruleName: null, country: null }) as {
        action: string;
        source: string | null;
        ruleName: string | null;
        country: string | null;
    })
}));
const audit = vi.hoisted(() => ({ recordAudit: vi.fn() }));

vi.mock("@polaris/db", () => ({ prisma: db }));
vi.mock("@/lib/audit-service", () => audit);
vi.mock("@/lib/session-device", () => ({ sessionClient: vi.fn(() => ({ label: "x" })) }));
vi.mock("@/lib/session-client-version", () => ({ followClientVersion: vi.fn() }));
vi.mock("@/lib/account-lifecycle", () => ({ restoreAccount: vi.fn() }));
vi.mock("@/lib/notifications/session-breach", () => ({ notifySessionCompromised: vi.fn() }));
vi.mock("@/lib/notifications/dispatch", () => ({ notify: vi.fn() }));
vi.mock("@/lib/session-directory", () => ({ describeOrigin: vi.fn(() => "here") }));
vi.mock("@/lib/notifications/notice-words", () => ({ wordsFor: vi.fn(async () => (key: string) => key) }));
vi.mock("@/lib/network-rules", () => ({
    evaluateAccountAccess: vi.fn(async () => ({ allowed: true, reason: null, country: null })),
    evaluateNetworkRules: vi.fn(async () => ({ allowed: true, reason: null, country: null }))
}));
vi.mock("@/lib/vpn/own-exit", () => ({ onOwnVpn: vi.fn(async () => false) }));
vi.mock("@/lib/account-rules", () => ({ listAccountRules: vi.fn(async () => []), ...rules }));
// No security profile: the guard behaves as it did before profiles existed.
vi.mock("@/lib/security-profile", () => ({ securityProfileOf: async () => null }));
vi.mock("@/lib/instance-security", () => ({
    getInstanceSecurity: vi.fn(async () => ({ requireSecondFactor: false })),
    owesPhishingResistantSignIn: vi.fn(async () => false),
    owesPhone: vi.fn(async () => false)
}));
vi.mock("@/lib/notifications/session-events", () => ({ notifySessionOpened: vi.fn(), notifySessionsClosed: vi.fn() }));
vi.mock("@/lib/two-factor-policy-service", () => ({ beginSignInStepUp: vi.fn(), STEP_UP_PATH: "/oauth/step-up" }));
vi.mock("@polaris/auth", async (importActual) => ({
    presentedSessionTokens: (await importActual<typeof import("@polaris/auth")>()).presentedSessionTokens,
    consumeSessionRotation: vi.fn(async () => false),
    rememberAccountDevice: vi.fn(),
    resolveSignInRules: vi.fn(async () => ({})),
    resolveEnforcedRules: vi.fn(async () => ({ allowedCidrs: [], allowedCountries: [], allowedContinents: [] })),
    takeSignInRecord: vi.fn(async () => ({ method: "password", secondFactor: null, authorizedBy: null }))
}));
vi.mock("@/lib/request-context", () => ({
    clientHost: vi.fn(async () => "polaris.example"),
    // The VPN: the address moved since the session was last seen.
    clientIp: vi.fn(async () => "198.51.100.20"),
    clientUserAgent: vi.fn(async () => "Mozilla/5.0"),
    clientUserAgentBrands: vi.fn(async () => null),
    clientUserAgentPlatform: vi.fn(async () => null)
}));

const { guardSession, revokeSessionsRefusedByRules } = await import("@/lib/session-guard");
const { endedAccounts, endedDigest, presentedDigests, ENDED_COOKIE } = await import("@/lib/ended-sessions");

const TOKEN = "OwnerTokenFixture0123456789abcdef";
const SESSION_COOKIE = "polaris.session_token";
const OWNER = "00000000-0000-4000-8000-0000000000a1";
const SESSION = "00000000-0000-4000-8000-0000000000b1";

function state() {
    return {
        sessionId: SESSION,
        userId: OWNER,
        approval: "approved",
        lockedAt: null,
        lastSeenAt: new Date(),
        ip: "203.0.113.7",
        host: "polaris.example",
        pinToAddress: null,
        userAgent: "Mozilla/5.0",
        userAgentBrands: null,
        userAgentPlatform: null,
        stepUp: null,
        deviceKey: null,
        viewAsUserId: null,
        viewAsRoleId: null,
        viewAsAt: null
    };
}

beforeEach(() => {
    vi.clearAllMocks();
    db.user.findUnique.mockResolvedValue({
        bannedAt: null,
        disabledAt: null,
        deletionRequestedAt: null,
        twoFactorEnabled: false,
        passwordChangeRequired: false,
        isAdmin: false,
        phones: [],
        security: {
            idleLockMinutes: 0,
            sessionMaxMinutes: 0,
            requireLoginApproval: false,
            bindSessionsToClient: false,
            pinSessionsToAddress: "off",
            lockdownAt: null
        }
    });
    db.sessionState.findUnique.mockResolvedValue(state());
    db.session.findUnique.mockResolvedValue({ token: TOKEN, userId: OWNER });
    db.session.deleteMany.mockResolvedValue({ count: 1 });
    db.endedSession.upsert.mockResolvedValue({});
    db.endedSession.deleteMany.mockResolvedValue({ count: 0 });
});

describe("a session a country rule ends on a background request", () => {
    it("is recorded under its token's hash, with the reason and nothing about the rule", async () => {
        rules.evaluateAccountRequest.mockResolvedValue({
            action: "block",
            source: "own",
            ruleName: "Only from Spain",
            country: "NL",
            vpnExcused: [], ownVpnExcused: []
        });
        // touch: false is a stream, a poll or a beacon - its redirect reaches nobody.
        const verdict = await guardSession({ userId: OWNER, sessionId: SESSION, sessionCreatedAt: new Date(), touch: false });
        expect(verdict).toEqual({ ok: false, redirect: "/oauth/login?blocked=1" });
        expect(db.endedSession.upsert).toHaveBeenCalledTimes(1);
        const written = db.endedSession.upsert.mock.calls[0]![0];
        expect(written.where.tokenHash).toBe(endedDigest(TOKEN));
        expect(written.create).toMatchObject({ userId: OWNER, sessionId: SESSION, reason: "blocked" });
        expect(JSON.stringify(written)).not.toContain("Only from Spain");
        // The owner's own activity is where the rule is named.
        expect(audit.recordAudit).toHaveBeenCalledWith(
            expect.objectContaining({
                action: "account.signin.blocked",
                metadata: { reason: "rule", rule: "Only from Spain" }
            })
        );
    });

    it("records nothing for the request that lost the race to end it", async () => {
        rules.evaluateAccountRequest.mockResolvedValue({ action: "block", source: "enforced", ruleName: null, country: null, vpnExcused: [], ownVpnExcused: [] });
        db.session.deleteMany.mockResolvedValue({ count: 0 });
        await guardSession({ userId: OWNER, sessionId: SESSION, sessionCreatedAt: new Date(), touch: false });
        expect(db.endedSession.upsert).not.toHaveBeenCalled();
    });

    it("is recorded too when a change to the rules ends it out of band", async () => {
        rules.evaluateAccountRequest.mockResolvedValue({ action: "block", source: "own", ruleName: "Work hours", country: null, vpnExcused: [], ownVpnExcused: [] });
        db.sessionState.findMany = vi.fn(async () => [
            { sessionId: SESSION, ip: "203.0.113.7", userAgent: null, userAgentBrands: null, userAgentPlatform: null, lockedAt: null }
        ]);
        (db.session as Record<string, unknown>).findMany = vi.fn(async () => [{ id: SESSION, token: TOKEN }]);
        expect(await revokeSessionsRefusedByRules(OWNER)).toBe(1);
        expect(db.endedSession.upsert.mock.calls[0]![0].where.tokenHash).toBe(endedDigest(TOKEN));
        expect(audit.recordAudit).toHaveBeenCalledWith(
            expect.objectContaining({ action: "account.signin.blocked", metadata: { reason: "rule", rule: "Work hours" } })
        );
    });
});

describe("the sign-in page reading it back", () => {
    const multi = `${SESSION_COOKIE}_multi-${TOKEN.toLowerCase()}`;

    it("finds the record through the multi-session cookie the browser kept", async () => {
        const presented = presentedDigests(`${multi}=${TOKEN}.sig; other=1`, SESSION_COOKIE);
        expect(presented.digests).toContain(endedDigest(TOKEN));

        db.endedSession.findMany.mockResolvedValue([
            {
                tokenHash: endedDigest(TOKEN),
                sessionId: SESSION,
                userId: OWNER,
                reason: "blocked",
                endedAt: new Date("2026-12-04T10:00:00Z"),
                user: { name: "Owner Fixture", email: "owner@fixture.test" }
            }
        ]);
        expect(await endedAccounts(presented, ["user-demo"])).toEqual([
            {
                id: SESSION,
                userId: OWNER,
                name: "Owner Fixture",
                email: "owner@fixture.test",
                reason: "blocked",
                endedAt: "2026-12-04T10:00:00.000Z"
            }
        ]);
    });

    it("finds it through the ended cookie once the multi-session one was tidied away", () => {
        const presented = presentedDigests(`${ENDED_COOKIE}=${endedDigest(TOKEN)}.not-a-digest`, SESSION_COOKIE);
        expect(presented.digests).toEqual([endedDigest(TOKEN)]);
    });

    it("drops, and forgets, an account this browser is signed in to again", async () => {
        db.endedSession.findMany.mockResolvedValue([
            {
                tokenHash: endedDigest(TOKEN),
                sessionId: SESSION,
                userId: OWNER,
                reason: "blocked",
                endedAt: new Date(),
                user: { name: "Owner Fixture", email: "owner@fixture.test" }
            }
        ]);
        expect(await endedAccounts({ digests: [endedDigest(TOKEN)], active: null }, [OWNER])).toEqual([]);
        expect(db.endedSession.deleteMany).toHaveBeenCalledWith({ where: { tokenHash: { in: [endedDigest(TOKEN)] } } });
    });

    it("asks nothing of the database for a browser that presents no token", async () => {
        expect(await endedAccounts(presentedDigests(null, SESSION_COOKIE), [])).toEqual([]);
        expect(db.endedSession.findMany).not.toHaveBeenCalled();
    });
});
