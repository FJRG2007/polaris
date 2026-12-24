/**
 * BUG-0432: a refusal that rests on a guessed location alone never ends a session.
 * An existing session is locked for a fresh proof of identity instead of deleted;
 * an explicit rule still ends it. A new sign-in is refused only when the location
 * is corroborated, and an administrator with a second factor is held, not refused.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const db = vi.hoisted(() => ({
    user: { findUnique: vi.fn() },
    passkey: { count: vi.fn(async () => 0) },
    sessionState: { findUnique: vi.fn(), create: vi.fn(), update: vi.fn(), updateMany: vi.fn(), findFirst: vi.fn() },
    session: { findUnique: vi.fn(), deleteMany: vi.fn() },
    endedSession: { upsert: vi.fn(), deleteMany: vi.fn(), findMany: vi.fn(), findFirst: vi.fn() }
}));
const rules = vi.hoisted(() => ({
    evaluateAccountRequest: vi.fn(async () => ({ action: "allow", source: null, ruleName: null, country: null }) as {
        action: string;
        geo?: { corroborated: boolean };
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
vi.mock("@polaris/auth", () => ({
    DBSC_COOKIE: "polaris.dbsc",
    presentedSessionTokens: () => [],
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
    db.sessionState.update.mockResolvedValue({});
    db.sessionState.updateMany.mockResolvedValue({ count: 1 });
});


const MOVED = { source: "enforced", ruleName: null, country: "US", vpnExcused: [], ownVpnExcused: [] };

describe("a session a location-only rule refuses", () => {
    for (const corroborated of [false, true]) {
        it(`is locked, not deleted, when its address moves (corroborated: ${corroborated})`, async () => {
            rules.evaluateAccountRequest.mockResolvedValue({ action: "block", geo: { corroborated }, ...MOVED });
            const verdict = await guardSession({ userId: OWNER, sessionId: SESSION, sessionCreatedAt: new Date(), touch: false });
            expect(verdict).toEqual({ ok: false, redirect: "/oauth/lock" });
            expect(db.session.deleteMany).not.toHaveBeenCalled();
            expect(db.endedSession.upsert).not.toHaveBeenCalled();
            expect(db.sessionState.update).toHaveBeenCalledWith(
                expect.objectContaining({ data: expect.objectContaining({ lockedAt: expect.any(Date) }) })
            );
            expect(audit.recordAudit).toHaveBeenCalledWith(
                expect.objectContaining({ action: "account.signin.geo-challenged", metadata: expect.objectContaining({ why: "existing", ip: "198.51.100.20" }) })
            );
        });
    }

    it("still ends the session when the refusal is an explicit rule, not a location", async () => {
        rules.evaluateAccountRequest.mockResolvedValue({ action: "block", ...MOVED, source: "own", ruleName: "Office address" });
        const verdict = await guardSession({ userId: OWNER, sessionId: SESSION, sessionCreatedAt: new Date(), touch: false });
        expect(verdict).toEqual({ ok: false, redirect: "/oauth/login?blocked=1" });
    });

    it("is locked, not deleted, when a rule change re-judges it", async () => {
        rules.evaluateAccountRequest.mockResolvedValue({ action: "block", geo: { corroborated: true }, ...MOVED });
        db.sessionState.findMany = vi.fn(async () => [
            { sessionId: SESSION, ip: "203.0.113.7", userAgent: null, userAgentBrands: null, userAgentPlatform: null, lockedAt: null }
        ]);
        expect(await revokeSessionsRefusedByRules(OWNER)).toBe(0);
        expect(db.session.deleteMany).not.toHaveBeenCalled();
        expect(db.sessionState.updateMany).toHaveBeenCalledWith(
            expect.objectContaining({ data: { lockedAt: expect.any(Date) } })
        );
    });
});
