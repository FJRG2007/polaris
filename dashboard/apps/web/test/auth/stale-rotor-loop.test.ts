/**
 * A phone whose browser lost the newest rotating cookie presented the previous
 * one for ever: the guard refused it and left the session alive, the sign-in
 * page found that session valid and sent it back to the app, and the browser
 * gave up with ERR_TOO_MANY_REDIRECTS. A page load now ends the session, a
 * background request still does not, and the sign-in page never sends back a
 * session the guard turns away.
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
vi.mock("@/lib/security-profile", () => ({
    securityProfileOf: async () => null,
    getInstanceSecurityProfile: async () => null
}));
vi.mock("@/lib/instance-security", () => ({
    getInstanceSecurity: vi.fn(async () => ({ requireSecondFactor: false })),
    owesPhishingResistantSignIn: vi.fn(async () => false),
    owesPhone: vi.fn(async () => false)
}));
vi.mock("@/lib/notifications/session-events", () => ({ notifySessionOpened: vi.fn(), notifySessionsClosed: vi.fn() }));
vi.mock("@/lib/two-factor-policy-service", () => ({ beginSignInStepUp: vi.fn(), STEP_UP_PATH: "/oauth/step-up" }));
vi.mock("@polaris/auth", async (importActual) => ({
    hasAnyUser: async () => true,
    listDeviceAccounts: async () => [],
    deviceAccountRoom: () => 1,
    MAX_DEVICE_ACCOUNTS: 5,
    presentedSessionTokens: (await importActual<typeof import("@polaris/auth")>()).presentedSessionTokens,
    consumeSessionRotation: vi.fn(async () => false),
    rememberAccountDevice: vi.fn(),
    resolveSignInRules: vi.fn(async () => ({})),
    resolveEnforcedRules: vi.fn(async () => ({ allowedCidrs: [], allowedCountries: [], allowedContinents: [] })),
    takeSignInRecord: vi.fn(async () => ({ method: "password", secondFactor: null, authorizedBy: null }))
}));
vi.mock("@/lib/request-context", () => ({
    clientIp: async () => "203.0.113.7",
    clientHost: vi.fn(async () => "polaris.example"),
    clientUserAgent: vi.fn(async () => "Mozilla/5.0"),
    clientUserAgentBrands: vi.fn(async () => null),
    clientUserAgentPlatform: vi.fn(async () => null)
}));

vi.mock("@/lib/device-sessions/device-registry", () => ({ settleSessionDevice: async () => {} }));
const sent = { headers: new Headers() };
const rotor = { verdict: "stale" as "stale" | null };
let alive = true;

vi.mock("next/headers", () => ({ headers: async () => sent.headers }));
vi.mock("next/navigation", () => ({
    redirect: (to: string) => {
        throw new Error(`redirect:${to}`);
    }
}));
vi.mock("@/lib/session-risk/engine", () => ({
    judgeSessionRisk: async () => rotor.verdict,
    standingCeiling: async () => null,
    deviceMarkOf: () => null,
    deviceMarksOf: () => [],
    noteDeviceMarks: vi.fn(),
    openSessionRisk: vi.fn(),
    afterStolenSession: vi.fn()
}));
vi.mock("@/lib/session", () => ({
    resolveSession: async () =>
        alive
            ? {
                  id: OWNER,
                  email: "owner@fixture.test",
                  name: "Owner Fixture",
                  isAdmin: false,
                  sessionId: SESSION,
                  sessionCreatedAt: new Date()
              }
            : null
}));
vi.mock("@/lib/auth", () => ({
    auth: { $context: Promise.resolve({ authCookies: { sessionToken: { name: "polaris.session_token" } } }) }
}));
vi.mock("@/lib/two-factor-challenge", () => ({ pendingTwoFactorUserId: async () => null }));
vi.mock("@/lib/connections/oauth", () => ({ connectionSignInOffered: async () => false }));
vi.mock("@/lib/chat/e2ee/flag", () => ({
    passwordLockEnabled: () => false,
    sealedChatServed: async () => false
}));
vi.mock("@/lib/phone-country", () => ({ requestPhoneCountry: async () => null }));
vi.mock("@/lib/ip-location", () => ({ locate: vi.fn() }));
vi.mock("@/app/oauth/login/login-form", () => ({ LoginForm: () => null }));
vi.mock("@/app/oauth/login/session-restore", () => ({ SessionRestore: () => null }));
vi.mock("@/components/i18n/messages", () => ({ Messages: () => null }));
vi.mock("@/components/session-risk/risk-status", () => ({ RiskStatus: () => null }));

const { guardSession } = await import("@/lib/session-guard");
const { default: LoginPage } = await import("@/app/oauth/login/page");
const { SessionRestore } = await import("@/app/oauth/login/session-restore");

const OWNER = "00000000-0000-4000-8000-0000000000a1";
const SESSION = "00000000-0000-4000-8000-0000000000b1";
const HELD = "fixture-".repeat(4);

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

const page = () => new Headers({ "sec-fetch-mode": "navigate", "sec-fetch-dest": "document" });
const script = () => new Headers({ "sec-fetch-mode": "cors", "sec-fetch-dest": "empty", accept: "*/*" });
const guard = () =>
    guardSession({ userId: OWNER, sessionId: SESSION, sessionCreatedAt: new Date(), touch: false });
const signInPage = () => LoginPage({ searchParams: Promise.resolve({ redirect: "/drive" }) });

beforeEach(() => {
    vi.clearAllMocks();
    alive = true;
    rotor.verdict = "stale";
    db.user.findUnique.mockResolvedValue({
        bannedAt: null,
        disabledAt: null,
        deletionRequestedAt: null,
        twoFactorEnabled: false,
        passwordChangeRequired: false,
        isAdmin: false,
        phones: [],
        security: null
    });
    db.sessionState.findUnique.mockResolvedValue(state());
    db.session.findUnique.mockResolvedValue({ token: HELD, userId: OWNER });
    db.session.deleteMany.mockImplementation(async () => {
        const count = alive ? 1 : 0;
        alive = false;
        return { count };
    });
    db.endedSession.upsert.mockResolvedValue({});
    db.endedSession.deleteMany.mockResolvedValue({ count: 0 });
    db.endedSession.findMany.mockResolvedValue([]);
});

describe("a browser left holding the previous rotating token", () => {
    const refused = { ok: false, redirect: "/oauth/login", stale: true };
    const again = () =>
        LoginPage({ searchParams: Promise.resolve({ redirect: "/drive", fresh: "1" }) });

    it("is only refused on background requests, however many stall together", async () => {
        sent.headers = script();
        for (let attempt = 0; attempt < 5; attempt++) expect(await guard()).toEqual(refused);
        expect(db.session.deleteMany).not.toHaveBeenCalled();
    });

    it("is never signed out by the guard, only asked to sign in", async () => {
        sent.headers = page();
        expect(await guard()).toEqual(refused);
        expect(alive).toBe(true);
    });

    it("keeps a page load that stalled across a rotation signed in", async () => {
        sent.headers = page();
        expect(await guard()).toEqual(refused);
        // The redirected request carries the cookies the browser holds now.
        rotor.verdict = null;
        await expect(signInPage()).rejects.toThrow("redirect:/drive");
        expect(alive).toBe(true);
    });

    it("is signed out once a fresh page load is still outdated", async () => {
        sent.headers = page();
        await expect(signInPage()).rejects.toThrow("redirect:/oauth/login?fresh=1&redirect=%2Fdrive");
        expect(alive).toBe(true);
        await expect(again()).resolves.toBeTruthy();
        expect(alive).toBe(false);
        expect(db.endedSession.upsert.mock.calls[0]![0].create).toMatchObject({ reason: "stale" });
    });

    it("is let to prove itself before anything ends, when the session has a device key", async () => {
        db.sessionState.findUnique.mockResolvedValue({ ...state(), risk: { keyId: "A".repeat(43) } });
        for (const headers of [page(), script()]) {
            sent.headers = headers;
            expect(await guard()).toEqual({ ...refused, provable: true });
            expect(await signInPage()).toMatchObject({ type: SessionRestore, props: { back: "/drive" } });
            expect(alive).toBe(true);
        }
        // Back from there without the key's answer: over, and it says so.
        sent.headers = page();
        await LoginPage({ searchParams: Promise.resolve({ redirect: "/drive", fresh: "2" }) });
        expect(alive).toBe(false);
        expect(db.endedSession.upsert.mock.calls[0]![0].create).toMatchObject({ reason: "stale" });
    });

    it("is signed out without fetch metadata too (a plain-HTTP address)", async () => {
        sent.headers = new Headers({ accept: "text/html,application/xhtml+xml" });
        await expect(again()).resolves.toBeTruthy();
        expect(alive).toBe(false);
    });

    it("never gets sent back into the app on a client-side transition", async () => {
        sent.headers = script();
        await expect(signInPage()).resolves.toBeTruthy();
        expect(alive).toBe(true);
    });

    it("still sends a session in good standing on to where it was going", async () => {
        rotor.verdict = null;
        sent.headers = page();
        await expect(signInPage()).rejects.toThrow("redirect:/drive");
    });

    it("sends a locked session to the lock screen, not round the sign-in page", async () => {
        rotor.verdict = null;
        sent.headers = page();
        db.sessionState.findUnique.mockResolvedValue({ ...state(), lockedAt: new Date() });
        await expect(signInPage()).rejects.toThrow("redirect:/oauth/lock?");
    });
});
