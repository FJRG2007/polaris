/**
 * Advanced protection, as the server enforces it.
 *
 * Three promises are pinned: a sign-in opened after enrolling some other way
 * than a passkey is held at the security-key step; a session that was already
 * open when the owner enrolled keeps working, because enrolling must never sign
 * anybody out; and the last two passkeys cannot be removed through the door the
 * browser calls directly.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const userSecurity = { findUnique: vi.fn(), upsert: vi.fn() };
const accountDevice = { findFirst: vi.fn(), findMany: vi.fn() };
const session = { findFirst: vi.fn(), findUnique: vi.fn() };
const sessionState = { findUnique: vi.fn(), findFirst: vi.fn() };
const setting = { findUnique: vi.fn() };
const user = { findUnique: vi.fn() };
const passkey = {
    update: vi.fn(),
    findMany: vi.fn(),
    findFirst: vi.fn(),
    count: vi.fn(),
    deleteMany: vi.fn()
};
const vaultPasskey = { deleteMany: vi.fn() };
const stepUpGrant = { findUnique: vi.fn() };
const $transaction = vi.fn();

vi.mock("@polaris/db", () => ({
    prisma: {
        userSecurity,
        accountDevice,
        session,
        sessionState,
        setting,
        user,
        passkey,
        vaultPasskey,
        stepUpGrant,
        $transaction
    }
}));

const { refuseProtectedEndpoint } = await import("../../src/auth.js");
const { advancedProtectionOwesKey, emailLinkSignInAllowed } = await import("../../src/security.js");

const ENROLLED_AT = new Date("2026-12-01T12:00:00Z");
const SIGNED_IN = { user: { id: "user-1" }, session: { id: "session-1" } };

function authFor(resolved: unknown) {
    return { api: { getSession: async () => resolved } } as never;
}

function post(path: string, body?: unknown): Request {
    return new Request(`https://polaris.local/api/auth${path}`, {
        method: "POST",
        ...(body === undefined
            ? {}
            : { headers: { "content-type": "application/json" }, body: JSON.stringify(body) })
    });
}

/** The account's security row: enrolled or not, and settled on every device. */
function enrolled(on: boolean) {
    userSecurity.findUnique.mockImplementation(
        async (args: { select?: Record<string, boolean> }) => {
            if (args.select?.advancedProtectionAt)
                return { advancedProtectionAt: on ? ENROLLED_AT : null };
            return {
                newDeviceGraceDays: 0,
                lockdownAt: null,
                advancedProtectionAt: on ? ENROLLED_AT : null
            };
        }
    );
}

beforeEach(() => {
    vi.clearAllMocks();
    session.findFirst.mockResolvedValue({ userAgent: "Chrome", state: null });
    sessionState.findUnique.mockResolvedValue({
        approval: "approved",
        lockedAt: null,
        stepUp: null,
        signInMethod: "password"
    });
    sessionState.findFirst.mockResolvedValue(null);
    setting.findUnique.mockResolvedValue(null);
    user.findUnique.mockResolvedValue({ isAdmin: false });
    passkey.count.mockResolvedValue(3);
    passkey.findFirst.mockResolvedValue({ credentialID: "cred-1" });
    passkey.deleteMany.mockResolvedValue({ count: 1 });
    $transaction.mockImplementation(async (run: (tx: unknown) => unknown) =>
        run({ passkey, vaultPasskey })
    );
    stepUpGrant.findUnique.mockResolvedValue({
        userId: "user-1",
        expiresAt: new Date(Date.now() + 60_000)
    });
});

describe("a session under advanced protection", () => {
    it("owes nothing while the account is not enrolled", async () => {
        enrolled(false);
        expect(await advancedProtectionOwesKey("user-1", "session-1")).toBe(false);
    });

    it("owes a passkey when it was opened after enrolling with a password", async () => {
        enrolled(true);
        session.findUnique.mockResolvedValue({
            createdAt: new Date(ENROLLED_AT.getTime() + 1_000)
        });
        expect(await advancedProtectionOwesKey("user-1", "session-1")).toBe(true);
    });

    it("keeps working when it was already open when the owner enrolled", async () => {
        enrolled(true);
        session.findUnique.mockResolvedValue({
            createdAt: new Date(ENROLLED_AT.getTime() - 1_000)
        });
        expect(await advancedProtectionOwesKey("user-1", "session-1")).toBe(false);
    });

    it("owes nothing when it was opened with a passkey", async () => {
        enrolled(true);
        session.findUnique.mockResolvedValue({
            createdAt: new Date(ENROLLED_AT.getTime() + 1_000)
        });
        sessionState.findUnique.mockResolvedValue({ signInMethod: "passkey" });
        expect(await advancedProtectionOwesKey("user-1", "session-1")).toBe(false);
    });

    it("owes nothing when its code was approved on a device that signed in with a passkey", async () => {
        // The iPhone app's web view cannot answer a passkey on a self-hosted
        // address; this is its way in (BUG-0508).
        enrolled(true);
        session.findUnique.mockResolvedValue({
            createdAt: new Date(ENROLLED_AT.getTime() + 1_000)
        });
        sessionState.findUnique.mockResolvedValue({
            userId: "user-1",
            signInMethod: "qr-code",
            keyVouched: true,
            authorizedBySessionId: "session-0"
        });
        expect(await advancedProtectionOwesKey("user-1", "session-1")).toBe(false);
    });

    it("owes a passkey when its code was approved on a device that did not sign in with one", async () => {
        enrolled(true);
        session.findUnique.mockResolvedValue({
            createdAt: new Date(ENROLLED_AT.getTime() + 1_000)
        });
        sessionState.findUnique.mockResolvedValue({
            userId: "user-1",
            signInMethod: "qr-code",
            keyVouched: false,
            authorizedBySessionId: "session-0"
        });
        expect(await advancedProtectionOwesKey("user-1", "session-1")).toBe(true);
    });

    it("owes a passkey when its sign-in was never recorded", async () => {
        enrolled(true);
        session.findUnique.mockResolvedValue({
            createdAt: new Date(ENROLLED_AT.getTime() + 1_000)
        });
        sessionState.findUnique.mockResolvedValue(null);
        expect(await advancedProtectionOwesKey("user-1", "session-1")).toBe(true);
    });

    it("is held at the security-key step on every protected door", async () => {
        enrolled(true);
        session.findUnique.mockResolvedValue({
            createdAt: new Date(ENROLLED_AT.getTime() + 1_000)
        });
        const refusal = await refuseProtectedEndpoint(
            authFor(SIGNED_IN),
            post("/two-factor/disable")
        );
        expect(refusal?.status).toBe(403);
        expect(await refusal?.json()).toMatchObject({ code: "KEY_SIGN_IN_REQUIRED" });
    });
});

describe("removing a passkey under advanced protection", () => {
    beforeEach(() => {
        session.findUnique.mockResolvedValue({
            createdAt: new Date(ENROLLED_AT.getTime() + 1_000)
        });
        sessionState.findUnique.mockResolvedValue({
            approval: "approved",
            lockedAt: null,
            stepUp: null,
            signInMethod: "passkey"
        });
    });

    it("is refused when it would leave fewer than two", async () => {
        enrolled(true);
        passkey.count.mockResolvedValue(2);
        const refusal = await refuseProtectedEndpoint(
            authFor(SIGNED_IN),
            post("/passkey/delete-passkey", { id: "pk-1" })
        );
        expect(refusal?.status).toBe(403);
        expect(await refusal?.json()).toMatchObject({ code: "ADVANCED_PROTECTION_KEYS" });
        expect(passkey.deleteMany).not.toHaveBeenCalled();
    });

    it("counts and removes in one serializable step with a spare left, answering as better-auth does", async () => {
        enrolled(true);
        passkey.count.mockResolvedValue(3);
        const answer = await refuseProtectedEndpoint(
            authFor(SIGNED_IN),
            post("/passkey/delete-passkey", { id: "pk-1" })
        );
        expect(answer?.status).toBe(200);
        expect(await answer?.json()).toEqual({ status: true });
        expect($transaction).toHaveBeenCalledWith(expect.any(Function), {
            isolationLevel: "Serializable"
        });
        expect(passkey.deleteMany).toHaveBeenCalledWith({
            where: { id: "pk-1", userId: "user-1" }
        });
        expect(vaultPasskey.deleteMany).toHaveBeenCalledWith({
            where: { userId: "user-1", credentialId: "cred-1" }
        });
    });

    it("removes nothing when another removal won the race, and says to try again", async () => {
        enrolled(true);
        $transaction.mockRejectedValueOnce(new Error("could not serialize access"));
        const answer = await refuseProtectedEndpoint(
            authFor(SIGNED_IN),
            post("/passkey/delete-passkey", { id: "pk-1" })
        );
        expect(answer?.status).toBe(409);
    });

    it("answers a passkey that is not the account's as not found", async () => {
        enrolled(true);
        passkey.findFirst.mockResolvedValue(null);
        const answer = await refuseProtectedEndpoint(
            authFor(SIGNED_IN),
            post("/passkey/delete-passkey", { id: "someone-else" })
        );
        expect(answer?.status).toBe(404);
        expect(passkey.deleteMany).not.toHaveBeenCalled();
    });

    it("refuses a body without a passkey id", async () => {
        enrolled(true);
        expect(
            (await refuseProtectedEndpoint(authFor(SIGNED_IN), post("/passkey/delete-passkey", {})))
                ?.status
        ).toBe(400);
        expect($transaction).not.toHaveBeenCalled();
    });

    it("is not limited at all without advanced protection", async () => {
        enrolled(false);
        passkey.count.mockResolvedValue(1);
        expect(
            await refuseProtectedEndpoint(
                authFor(SIGNED_IN),
                post("/passkey/delete-passkey", { id: "pk-1" })
            )
        ).toBeNull();
        expect($transaction).not.toHaveBeenCalled();
    });
});

describe("an emailed sign-in link", () => {
    it("is never sent to an enrolled account, even with the switch on", async () => {
        user.findUnique.mockResolvedValue({ id: "user-1", bannedAt: null });
        enrolled(true);
        expect(await emailLinkSignInAllowed("owner@example.test")).toBe(false);
    });
});
