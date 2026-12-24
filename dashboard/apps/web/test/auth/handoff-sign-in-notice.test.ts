/**
 * BUG-0178: a tab the page itself carried to the instance's own LAN address
 * (`/api/instance/handoff/redeem`) was announced as a new sign-in - "Brave on
 * Windows - 192.168.1.20" for a person who never signed in anywhere. A
 * continuation of a session is recorded as one and not announced; anything that
 * is not provably one still is.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const db = vi.hoisted(() => ({
    user: { findUnique: vi.fn() },
    sessionState: {
        findUnique: vi.fn(),
        create: vi.fn(),
        update: vi.fn(),
        updateMany: vi.fn(),
        findFirst: vi.fn()
    },
    session: { deleteMany: vi.fn() },
    rateLimitCounter: { create: vi.fn(), deleteMany: vi.fn() }
}));
const notices = vi.hoisted(() => ({ notifySessionOpened: vi.fn(), notifySessionsClosed: vi.fn() }));
const dispatch = vi.hoisted(() => ({ notify: vi.fn() }));
const audit = vi.hoisted(() => ({ recordAudit: vi.fn() }));
const policy = vi.hoisted(() => ({ beginSignInStepUp: vi.fn() }));
const authPackage = vi.hoisted(() => ({
    consumeSessionRotation: vi.fn(async () => false),
    rememberAccountDevice: vi.fn(),
    resolveSignInRules: vi.fn(async () => ({})),
    resolveEnforcedRules: vi.fn(async () => ({
        allowedCidrs: [],
        allowedCountries: [],
        allowedContinents: []
    })),
    takeSignInRecord: vi.fn()
}));

vi.mock("@polaris/db", () => ({ prisma: db }));
vi.mock("@/lib/audit-service", () => audit);
vi.mock("@/lib/session-device", () => ({ sessionClient: vi.fn(() => ({ label: "x" })) }));
vi.mock("@/lib/session-client-version", () => ({ followClientVersion: vi.fn() }));
vi.mock("@/lib/account-lifecycle", () => ({ restoreAccount: vi.fn() }));
vi.mock("@/lib/notifications/session-breach", () => ({ notifySessionCompromised: vi.fn() }));
vi.mock("@/lib/notifications/dispatch", () => dispatch);
vi.mock("@/lib/session-directory", () => ({
    describeOrigin: vi.fn(() => "Brave on Windows - 192.168.1.20")
}));
vi.mock("@/lib/notifications/notice-words", () => ({
    wordsFor: vi.fn(async () => (key: string) => key)
}));
vi.mock("@/lib/vpn/own-exit", () => ({ onOwnVpn: vi.fn(async () => false) }));
vi.mock("@/lib/account-rules", () => ({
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
// No security profile: the guard behaves as it did before profiles existed.
vi.mock("@/lib/security-profile", () => ({ securityProfileOf: async () => null }));
vi.mock("@/lib/instance-security", () => ({
    getInstanceSecurity: vi.fn(async () => ({
        requireSecondFactor: false,
        requireLoginApproval: false
    })),
    owesPhishingResistantSignIn: vi.fn(async () => false),
    owesPhone: vi.fn(async () => false)
}));
vi.mock("@/lib/notifications/session-events", () => notices);
vi.mock("@/lib/two-factor-policy-service", () => ({ ...policy, STEP_UP_PATH: "/oauth/step-up" }));
vi.mock("@polaris/auth", () => authPackage);
vi.mock("@/lib/request-context", () => ({
    clientHost: vi.fn(async () => "lan-192-168-1-5.example.com"),
    clientIp: vi.fn(async () => "192.168.1.20"),
    clientUserAgent: vi.fn(async () => "Mozilla/5.0"),
    clientUserAgentBrands: vi.fn(async () => null),
    clientUserAgentPlatform: vi.fn(async () => null)
}));

import { guardSession } from "@/lib/session-guard";

const input = { userId: "user-1", sessionId: "moved-1", sessionCreatedAt: new Date() };
const MOVE = {
    method: "address-handoff",
    secondFactor: "totp",
    authorizedBy: { sessionId: "domain-1", device: "Brave on Windows" }
};

function account(requireLoginApproval = false) {
    return {
        bannedAt: null,
        disabledAt: null,
        deletionRequestedAt: null,
        twoFactorEnabled: false,
        passwordChangeRequired: false,
        phones: [],
        security: {
            idleLockMinutes: 0,
            sessionMaxMinutes: 0,
            requireLoginApproval,
            bindSessionsToClient: false,
            pinSessionsToAddress: "off",
            lockdownAt: null
        }
    };
}

beforeEach(() => {
    vi.clearAllMocks();
    db.user.findUnique.mockResolvedValue(account());
    db.sessionState.findUnique.mockResolvedValue(null);
    db.sessionState.create.mockResolvedValue({});
    db.sessionState.updateMany.mockResolvedValue({ count: 1 });
    // The session the move came from: this account's, live, approved, owing nothing.
    db.sessionState.findFirst.mockResolvedValue({ sessionId: "domain-1" });
    db.rateLimitCounter.deleteMany.mockResolvedValue({ count: 1 });
    policy.beginSignInStepUp.mockResolvedValue({ stepUp: null, country: null });
    authPackage.takeSignInRecord.mockResolvedValue(MOVE);
});

describe("a session carried to another address of the same Polaris", () => {
    it("is not announced as a new sign-in", async () => {
        expect((await guardSession(input)).ok).toBe(true);
        expect(notices.notifySessionOpened).not.toHaveBeenCalled();
        expect(dispatch.notify).not.toHaveBeenCalled();
    });

    it("is recorded honestly, as a move from the session it came from", async () => {
        await guardSession(input);
        expect(db.sessionState.updateMany.mock.calls[0]![0].data).toMatchObject({
            signInMethod: "address-handoff",
            authorizedBySessionId: "domain-1"
        });
        const signIn = audit.recordAudit.mock.calls.find(
            ([entry]) => entry.action === "account.signin"
        )?.[0];
        expect(signIn?.metadata).toMatchObject({ method: "address-handoff", continued: true });
    });

    it("spends the mark the redeem left on this very session", async () => {
        await guardSession(input);
        expect(db.rateLimitCounter.deleteMany.mock.calls[0]![0].where.key).toBe(
            "handoff-session:moved-1"
        );
    });

    it("owes no factor the session it came from already answered", async () => {
        await guardSession(input);
        expect(policy.beginSignInStepUp).not.toHaveBeenCalled();
    });

    it("is not held for approval when the account asks for approvals", async () => {
        db.user.findUnique.mockResolvedValue(account(true));
        expect((await guardSession(input)).ok).toBe(true);
        expect(db.sessionState.updateMany.mock.calls[0]![0].data.approval).toBe("approved");
        expect(dispatch.notify).not.toHaveBeenCalled();
    });
});

describe("a session that is not provably a continuation", () => {
    it("announces a password sign-in, as always", async () => {
        authPackage.takeSignInRecord.mockResolvedValue({
            method: "password",
            secondFactor: null,
            authorizedBy: null
        });
        await guardSession(input);
        expect(notices.notifySessionOpened).toHaveBeenCalledWith({
            userId: "user-1",
            // The session names the one notice its device keeps on the bell (BUG-0313).
            sessionId: "moved-1",
            origin: "Brave on Windows - 192.168.1.20"
        });
        expect(db.rateLimitCounter.deleteMany).not.toHaveBeenCalled();
    });

    it("announces a passkey or scanned-code sign-in", async () => {
        for (const method of ["passkey", "qr-code"]) {
            notices.notifySessionOpened.mockClear();
            authPackage.takeSignInRecord.mockResolvedValue({
                method,
                secondFactor: null,
                authorizedBy: null
            });
            await guardSession(input);
            expect(notices.notifySessionOpened).toHaveBeenCalledTimes(1);
        }
    });

    it("announces a session that collected a move's note but was not the one the redeem created", async () => {
        // Another browser signing in at the same moment collects the per-account
        // note; only the session the redeem marked is a continuation.
        db.rateLimitCounter.deleteMany.mockResolvedValue({ count: 0 });
        await guardSession(input);
        expect(notices.notifySessionOpened).toHaveBeenCalledTimes(1);
        expect(policy.beginSignInStepUp).toHaveBeenCalled();
    });

    it("announces a move whose original session has ended since", async () => {
        db.sessionState.findFirst.mockResolvedValue(null);
        await guardSession(input);
        expect(notices.notifySessionOpened).toHaveBeenCalledTimes(1);
    });

    it("announces a move that names no session it came from", async () => {
        authPackage.takeSignInRecord.mockResolvedValue({ ...MOVE, authorizedBy: null });
        await guardSession(input);
        expect(notices.notifySessionOpened).toHaveBeenCalledTimes(1);
    });

    it("asks only after a live, approved session that owes nothing, of this same account", async () => {
        db.sessionState.findFirst.mockResolvedValue(null);
        await guardSession(input);
        const asked = db.sessionState.findFirst.mock.calls.map(([query]) => query.where);
        expect(asked).toContainEqual(
            expect.objectContaining({
                sessionId: "domain-1",
                userId: "user-1",
                approval: "approved",
                stepUp: null
            })
        );
    });
});

describe("a session let in by scanning or typing the sign-in code", () => {
    const SCANNED = {
        method: "qr-code",
        secondFactor: null,
        authorizedBy: { sessionId: "phone-1", device: "Safari on iOS" }
    };

    function written() {
        return db.sessionState.updateMany.mock.calls[0]![0].data;
    }

    it("counts as a key sign-in when the approving session signed in with one", async () => {
        authPackage.takeSignInRecord.mockResolvedValue(SCANNED);
        db.sessionState.findFirst.mockResolvedValue({ signInMethod: "passkey", keyVouched: false });
        await guardSession(input);
        expect(written()).toMatchObject({ signInMethod: "qr-code", keyVouched: true });
    });

    it("carries the vouch along a chain of approvals rooted in a key", async () => {
        authPackage.takeSignInRecord.mockResolvedValue(SCANNED);
        db.sessionState.findFirst.mockResolvedValue({ signInMethod: "qr-code", keyVouched: true });
        await guardSession(input);
        expect(written().keyVouched).toBe(true);
    });

    it("does not count when the approving session signed in some other way", async () => {
        authPackage.takeSignInRecord.mockResolvedValue(SCANNED);
        db.sessionState.findFirst.mockResolvedValue({
            signInMethod: "password",
            keyVouched: false
        });
        await guardSession(input);
        expect(written().keyVouched).toBe(false);
    });

    it("does not count when the approving session is gone or another account's", async () => {
        authPackage.takeSignInRecord.mockResolvedValue(SCANNED);
        db.sessionState.findFirst.mockResolvedValue(null);
        await guardSession(input);
        expect(written().keyVouched).toBe(false);
        const asked = db.sessionState.findFirst.mock.calls.map(([query]) => query.where);
        expect(asked).toContainEqual(
            expect.objectContaining({
                sessionId: "phone-1",
                userId: "user-1",
                approval: "approved"
            })
        );
    });

    it("keeps the vouch a replaced session carried to it", async () => {
        authPackage.takeSignInRecord.mockResolvedValue({
            method: "qr-code",
            secondFactor: null,
            authorizedBy: null,
            keyVouched: true
        });
        await guardSession(input);
        expect(written().keyVouched).toBe(true);
    });

    it("never vouches for a sign-in nobody approved", async () => {
        authPackage.takeSignInRecord.mockResolvedValue({
            method: "password",
            secondFactor: null,
            authorizedBy: null
        });
        await guardSession(input);
        expect(written().keyVouched).toBe(false);
    });
});
