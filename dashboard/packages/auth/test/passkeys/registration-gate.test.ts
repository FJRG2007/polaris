/**
 * The gate in front of the better-auth endpoints that change what protects an
 * account.
 *
 * Two rules meet here, and both exist because the ceremony behind them proves the
 * wrong thing: WebAuthn proves the device, so an open session left on a borrowed
 * screen was enough to attach a permanent way in. The password confirmation is
 * what makes adding a passkey a deliberate act, and the new-device wait is what
 * stops somebody who has just taken the password using it to lock the owner out.
 *
 * What is pinned is which requests are stopped and which are waved through. A
 * gate that refused a sign-in would be worse than no gate at all, and a gate that
 * missed one of the endpoints would read as protection that is not there.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const userSecurity = { findUnique: vi.fn(), upsert: vi.fn() };
const accountDevice = { findFirst: vi.fn(), findMany: vi.fn() };
const session = { findFirst: vi.fn() };
const sessionState = { findUnique: vi.fn(), findFirst: vi.fn(), updateMany: vi.fn() };
const setting = { findUnique: vi.fn() };
const user = { findUnique: vi.fn() };
const passkey = { update: vi.fn(), findMany: vi.fn(), count: vi.fn(), findUnique: vi.fn() };
const stepUpGrant = { findUnique: vi.fn() };

vi.mock("@polaris/db", () => ({
    prisma: {
        userSecurity,
        accountDevice,
        session,
        sessionState,
        setting,
        user,
        passkey,
        stepUpGrant
    }
}));

const { closeKeyRecovery, refuseProtectedEndpoint } = await import("../../src/auth.js");

const SIGNED_IN = { user: { id: "user-1" }, session: { id: "session-1" } };

/** An auth instance that resolves whichever session the test wants. */
function authFor(resolved: unknown) {
    return { api: { getSession: async () => resolved } } as never;
}

function post(path: string): Request {
    return new Request(`https://polaris.local/api/auth${path}`, { method: "POST" });
}

/** The account settled and its password proved a moment ago. */
function readyToRegister() {
    userSecurity.findUnique.mockImplementation(
        async (args: { select?: Record<string, boolean> }) =>
            args.select?.reauthUntil
                ? { reauthUntil: new Date(Date.now() + 60_000), reauthSessionId: "session-1" }
                : { newDeviceGraceDays: 0 }
    );
}

beforeEach(() => {
    vi.clearAllMocks();
    session.findFirst.mockResolvedValue({ userAgent: "Chrome", state: null });
    // A session the dashboard has already cleared, which is every case below
    // that is not about the approval gate.
    sessionState.findUnique.mockResolvedValue({
        approval: "approved",
        lockedAt: null,
        stepUp: null
    });
    sessionState.findFirst.mockResolvedValue(null);
    // No instance policy stored: nobody is required to sign in with a key.
    setting.findUnique.mockResolvedValue(null);
    user.findUnique.mockResolvedValue({ isAdmin: false });
    passkey.count.mockResolvedValue(0);
    // This session confirmed it is its owner a moment ago, which every case
    // below that is not about that confirmation assumes.
    stepUpGrant.findUnique.mockResolvedValue({
        userId: "user-1",
        expiresAt: new Date(Date.now() + 60_000)
    });
});

describe("the route that hands back an authenticator's secret", () => {
    it("does not exist, for a session in good standing or none at all", async () => {
        readyToRegister();
        for (const who of [SIGNED_IN, null]) {
            const answer = await refuseProtectedEndpoint(authFor(who), post("/two-factor/get-totp-uri"));
            expect(answer?.status).toBe(404);
            expect(await answer?.text()).toBe("");
        }
    });
});

describe("the device moves a stolen signed-in session would use", () => {
    const DEVICE_MOVES = [
        "/revoke-session",
        "/revoke-sessions",
        "/revoke-other-sessions",
        "/passkey/delete-passkey"
    ];

    it("are refused without a fresh confirmation, as the account page refuses them", async () => {
        userSecurity.findUnique.mockResolvedValue({ newDeviceGraceDays: 0 });
        for (const grant of [
            null,
            { userId: "user-1", expiresAt: new Date(Date.now() - 1_000) },
            { userId: "user-2", expiresAt: new Date(Date.now() + 60_000) }
        ]) {
            stepUpGrant.findUnique.mockResolvedValue(grant);
            for (const path of DEVICE_MOVES) {
                const refusal = await refuseProtectedEndpoint(authFor(SIGNED_IN), post(path));
                expect(refusal?.status, path).toBe(403);
                expect(await refusal?.json()).toMatchObject({ code: "STEP_UP_REQUIRED" });
            }
        }
        expect(stepUpGrant.findUnique).toHaveBeenCalledWith(
            expect.objectContaining({
                where: { sessionId_purpose: { sessionId: "session-1", purpose: "device-security" } }
            })
        );
    });

    it("go through with one", async () => {
        userSecurity.findUnique.mockResolvedValue({ newDeviceGraceDays: 0 });
        for (const path of DEVICE_MOVES)
            expect(await refuseProtectedEndpoint(authFor(SIGNED_IN), post(path)), path).toBeNull();
    });

    it("ask nothing more of the other endpoints", async () => {
        stepUpGrant.findUnique.mockResolvedValue(null);
        userSecurity.findUnique.mockResolvedValue({ newDeviceGraceDays: 0 });
        for (const path of ["/list-sessions", "/two-factor/disable", "/update-user"]) {
            expect(await refuseProtectedEndpoint(authFor(SIGNED_IN), post(path)), path).toBeNull();
        }
    });
});

describe("an instance that requires passkeys or security keys", () => {
    function requireKeys(scope: "admins" | "everyone") {
        setting.findUnique.mockResolvedValue({
            value: JSON.stringify({
                requireSecondFactor: true,
                acceptedFactors: ["totp"],
                requirePhishingResistant: scope
            })
        });
    }

    it("refuses every protected door to a session opened with a password", async () => {
        requireKeys("everyone");
        sessionState.findUnique.mockResolvedValue({
            approval: "approved",
            lockedAt: null,
            stepUp: null,
            signInMethod: "password"
        });
        passkey.count.mockResolvedValue(2);
        for (const path of [
            "/passkey/delete-passkey",
            "/two-factor/disable",
            "/revoke-sessions",
            "/change-password",
            "/passkey/generate-register-options"
        ]) {
            const refusal = await refuseProtectedEndpoint(authFor(SIGNED_IN), post(path));
            expect(refusal?.status, path).toBe(403);
            expect(await refusal?.json()).toMatchObject({ code: "KEY_SIGN_IN_REQUIRED" });
        }
    });

    it("lets that session register the account's first key, and nothing else", async () => {
        requireKeys("everyone");
        readyToRegister();
        sessionState.findUnique.mockResolvedValue({
            approval: "approved",
            lockedAt: null,
            stepUp: null,
            signInMethod: "password"
        });
        expect(
            await refuseProtectedEndpoint(
                authFor(SIGNED_IN),
                post("/passkey/generate-register-options")
            )
        ).toBeNull();
        const refusal = await refuseProtectedEndpoint(
            authFor(SIGNED_IN),
            post("/two-factor/disable")
        );
        expect(await refusal?.json()).toMatchObject({ code: "KEY_SIGN_IN_REQUIRED" });
    });

    it("leaves a session opened with a key alone", async () => {
        requireKeys("everyone");
        readyToRegister();
        sessionState.findUnique.mockResolvedValue({
            approval: "approved",
            lockedAt: null,
            stepUp: null,
            signInMethod: "passkey"
        });
        passkey.count.mockResolvedValue(1);
        expect(
            await refuseProtectedEndpoint(
                authFor(SIGNED_IN),
                post("/passkey/generate-register-options")
            )
        ).toBeNull();
    });

    it("lets a session that spent a backup code register a new key while the others are lost", async () => {
        requireKeys("everyone");
        readyToRegister();
        passkey.count.mockResolvedValue(2);
        sessionState.findUnique.mockResolvedValue({
            approval: "approved",
            lockedAt: null,
            stepUp: null,
            signInMethod: "password",
            keyRecoveryAt: new Date(Date.now() - 60_000)
        });
        expect(
            await refuseProtectedEndpoint(
                authFor(SIGNED_IN),
                post("/passkey/generate-register-options")
            )
        ).toBeNull();
        const refusal = await refuseProtectedEndpoint(
            authFor(SIGNED_IN),
            post("/two-factor/disable")
        );
        expect(await refusal?.json()).toMatchObject({ code: "KEY_SIGN_IN_REQUIRED" });
    });

    it("closes that way again once the backup code's window has passed", async () => {
        requireKeys("everyone");
        readyToRegister();
        passkey.count.mockResolvedValue(2);
        sessionState.findUnique.mockResolvedValue({
            approval: "approved",
            lockedAt: null,
            stepUp: null,
            signInMethod: "password",
            keyRecoveryAt: new Date(Date.now() - 20 * 60_000)
        });
        const refusal = await refuseProtectedEndpoint(
            authFor(SIGNED_IN),
            post("/passkey/generate-register-options")
        );
        expect(await refusal?.json()).toMatchObject({ code: "KEY_SIGN_IN_REQUIRED" });
    });

    it("leaves a session approved by a key-signed device alone", async () => {
        requireKeys("everyone");
        readyToRegister();
        passkey.count.mockResolvedValue(1);
        sessionState.findUnique.mockResolvedValue({
            approval: "approved",
            lockedAt: null,
            stepUp: null,
            signInMethod: "qr-code",
            keyVouched: true
        });
        expect(
            await refuseProtectedEndpoint(authFor(SIGNED_IN), post("/revoke-sessions"))
        ).toBeNull();
    });

    it("still holds a scanned-code session nobody with a key vouched for", async () => {
        requireKeys("everyone");
        passkey.count.mockResolvedValue(1);
        sessionState.findUnique.mockResolvedValue({
            approval: "approved",
            lockedAt: null,
            stepUp: null,
            signInMethod: "qr-code",
            keyVouched: false
        });
        const refusal = await refuseProtectedEndpoint(authFor(SIGNED_IN), post("/revoke-sessions"));
        expect(await refusal?.json()).toMatchObject({ code: "KEY_SIGN_IN_REQUIRED" });
    });

    it("covers only administrators when it is set to administrators", async () => {
        requireKeys("admins");
        sessionState.findUnique.mockResolvedValue({
            approval: "approved",
            lockedAt: null,
            stepUp: null,
            signInMethod: "password"
        });
        passkey.count.mockResolvedValue(1);
        expect(
            await refuseProtectedEndpoint(authFor(SIGNED_IN), post("/revoke-sessions"))
        ).toBeNull();
        user.findUnique.mockResolvedValue({ isAdmin: true });
        const refusal = await refuseProtectedEndpoint(authFor(SIGNED_IN), post("/revoke-sessions"));
        expect(refusal?.status).toBe(403);
    });
});

describe("a sign-in the new-device rule holds for a passkey", () => {
    const DOORS = [
        "/passkey/generate-register-options",
        "/passkey/verify-registration",
        "/passkey/delete-passkey",
        "/change-password",
        "/revoke-other-sessions",
        "/two-factor/disable",
        "/list-sessions"
    ];

    it("is refused at every door, with its password proved and no key policy on the instance", async () => {
        readyToRegister();
        sessionState.findUnique.mockResolvedValue({
            approval: "approved",
            lockedAt: null,
            stepUp: null,
            newDeviceRule: "passkey",
            signInMethod: "password"
        });
        passkey.count.mockResolvedValue(1);
        for (const path of DOORS) {
            const refusal = await refuseProtectedEndpoint(authFor(SIGNED_IN), post(path));
            expect(refusal?.status, path).toBe(403);
            expect(await refusal?.json(), path).toMatchObject({ code: "SESSION_NOT_CLEARED" });
        }
    });

    it("is let through once it signed in with a passkey", async () => {
        readyToRegister();
        sessionState.findUnique.mockResolvedValue({
            approval: "approved",
            lockedAt: null,
            stepUp: null,
            newDeviceRule: "passkey",
            signInMethod: "passkey"
        });
        passkey.count.mockResolvedValue(1);
        expect(
            await refuseProtectedEndpoint(
                authFor(SIGNED_IN),
                post("/passkey/generate-register-options")
            )
        ).toBeNull();
    });
});

describe("refuseProtectedEndpoint", () => {
    it("ignores every endpoint that does not change the account's protection", async () => {
        for (const path of [
            "/sign-in/email",
            "/passkey/generate-authenticate-options",
            "/passkey/verify-authentication",
            "/two-factor/verify-totp",
            "/get-session"
        ]) {
            expect(await refuseProtectedEndpoint(authFor(SIGNED_IN), post(path))).toBeNull();
        }
    });

    it("leaves an unauthenticated request to better-auth", async () => {
        // Answering it here would only invent a second opinion about who is
        // signed in, and better-auth refuses it anyway.
        const refusal = await refuseProtectedEndpoint(
            authFor(null),
            post("/passkey/generate-register-options")
        );
        expect(refusal).toBeNull();
    });

    it("refuses to start a registration the password has not been confirmed for", async () => {
        userSecurity.findUnique.mockImplementation(
            async (args: { select?: Record<string, boolean> }) =>
                args.select?.reauthUntil ? null : { newDeviceGraceDays: 0 }
        );
        const refusal = await refuseProtectedEndpoint(
            authFor(SIGNED_IN),
            post("/passkey/generate-register-options")
        );
        expect(refusal?.status).toBe(403);
        expect(await refusal?.json()).toMatchObject({ code: "PASSWORD_NOT_CONFIRMED" });
    });

    it("refuses a confirmation another session proved", async () => {
        userSecurity.findUnique.mockImplementation(
            async (args: { select?: Record<string, boolean> }) =>
                args.select?.reauthUntil
                    ? {
                          reauthUntil: new Date(Date.now() + 60_000),
                          reauthSessionId: "another-session"
                      }
                    : { newDeviceGraceDays: 0 }
        );
        const refusal = await refuseProtectedEndpoint(
            authFor(SIGNED_IN),
            post("/passkey/generate-register-options")
        );
        expect(refusal?.status).toBe(403);
    });

    it("refuses a confirmation that has expired", async () => {
        userSecurity.findUnique.mockImplementation(
            async (args: { select?: Record<string, boolean> }) =>
                args.select?.reauthUntil
                    ? { reauthUntil: new Date(Date.now() - 1_000), reauthSessionId: "session-1" }
                    : { newDeviceGraceDays: 0 }
        );
        const refusal = await refuseProtectedEndpoint(
            authFor(SIGNED_IN),
            post("/passkey/generate-register-options")
        );
        expect(refusal?.status).toBe(403);
    });

    it("lets a confirmed registration through", async () => {
        readyToRegister();
        expect(
            await refuseProtectedEndpoint(
                authFor(SIGNED_IN),
                post("/passkey/generate-register-options")
            )
        ).toBeNull();
    });

    it("holds a device still serving the account's wait, before asking for anything else", async () => {
        userSecurity.findUnique.mockResolvedValue({ newDeviceGraceDays: 7 });
        // Seen for the first time just now, which is what a device serving the
        // wait looks like in the register.
        accountDevice.findMany.mockResolvedValue([
            { userAgent: "Chrome", firstSeenAt: new Date() }
        ]);
        // Some other browser opened the account, so this one is genuinely new to it
        // rather than the founding device the wait never applies to.
        accountDevice.findFirst.mockResolvedValue({ userAgent: "Some other browser" });
        for (const path of [
            "/passkey/generate-register-options",
            "/passkey/delete-passkey",
            "/passkey/update-passkey",
            "/two-factor/enable",
            "/two-factor/disable"
        ]) {
            const refusal = await refuseProtectedEndpoint(authFor(SIGNED_IN), post(path));
            expect(refusal?.status, path).toBe(403);
            expect(await refusal?.json()).toMatchObject({ code: "NEW_DEVICE_WAITING" });
        }
    });

    it("asks the settled device for nothing beyond the registration ceremony", async () => {
        // Removing a passkey and dropping the authenticator only ever take a way
        // in away; the password is what better-auth already asks for on those.
        userSecurity.findUnique.mockResolvedValue({ newDeviceGraceDays: 0 });
        for (const path of ["/passkey/delete-passkey", "/two-factor/disable"]) {
            expect(await refuseProtectedEndpoint(authFor(SIGNED_IN), post(path))).toBeNull();
        }
    });
});

describe("a session the dashboard has not let in", () => {
    const GATED = [
        "/two-factor/enable",
        "/passkey/generate-register-options",
        "/revoke-other-sessions",
        "/revoke-sessions",
        "/revoke-session",
        "/change-password",
        "/list-sessions",
        "/update-user"
    ];

    it("is refused while it waits for another device's approval", async () => {
        sessionState.findUnique.mockResolvedValue({
            approval: "pending",
            lockedAt: null,
            stepUp: null
        });
        for (const path of GATED) {
            const refusal = await refuseProtectedEndpoint(authFor(SIGNED_IN), post(path));
            expect(refusal?.status, path).toBe(403);
            expect(await refusal?.json()).toMatchObject({ code: "SESSION_NOT_CLEARED" });
        }
    });

    it("is refused while its screen is locked", async () => {
        sessionState.findUnique.mockResolvedValue({
            approval: "approved",
            lockedAt: new Date(),
            stepUp: null
        });
        const refusal = await refuseProtectedEndpoint(
            authFor(SIGNED_IN),
            post("/revoke-other-sessions")
        );
        expect(refusal?.status).toBe(403);
    });

    it("is refused before its first page when the account would hold it for approval", async () => {
        // The shortcut: sign in, never open a page, and arm an authenticator or
        // end the sessions that could approve - either one used to walk through.
        sessionState.findUnique.mockResolvedValue(null);
        sessionState.findFirst.mockResolvedValue({ sessionId: "approved-elsewhere" });
        userSecurity.findUnique.mockResolvedValue({
            requireLoginApproval: true,
            newDeviceGraceDays: 0
        });
        for (const path of ["/two-factor/enable", "/revoke-other-sessions"]) {
            const refusal = await refuseProtectedEndpoint(authFor(SIGNED_IN), post(path));
            expect(refusal?.status, path).toBe(403);
        }
    });

    it("is let through before its first page when nothing would hold it", async () => {
        sessionState.findUnique.mockResolvedValue(null);
        userSecurity.findUnique.mockResolvedValue({
            requireLoginApproval: false,
            newDeviceGraceDays: 0
        });
        expect(
            await refuseProtectedEndpoint(authFor(SIGNED_IN), post("/revoke-other-sessions"))
        ).toBeNull();

        // Nobody else is signed in to ask, which is the case the gate lets in.
        userSecurity.findUnique.mockResolvedValue({
            requireLoginApproval: true,
            newDeviceGraceDays: 0
        });
        sessionState.findFirst.mockResolvedValue(null);
        expect(
            await refuseProtectedEndpoint(authFor(SIGNED_IN), post("/revoke-other-sessions"))
        ).toBeNull();
    });

    it("is refused while its sign-in still owes factors its account asks for", async () => {
        // The shortcut this closes: the password and one factor, then disarm the
        // other factors before the extra step is answered, so it is never owed.
        for (const stepUp of ["deciding", JSON.stringify({ need: 2, done: ["email"] })]) {
            sessionState.findUnique.mockResolvedValue({
                approval: "approved",
                lockedAt: null,
                stepUp
            });
            for (const path of GATED) {
                const refusal = await refuseProtectedEndpoint(authFor(SIGNED_IN), post(path));
                expect(refusal?.status, path).toBe(403);
                expect(await refusal?.json()).toMatchObject({ code: "SESSION_NOT_CLEARED" });
            }
        }
    });

    it("is refused before its first page when the account has a second factor", async () => {
        // Whether that sign-in owes more is decided on its first page; until
        // then nothing it could owe may be taken away.
        sessionState.findUnique.mockResolvedValue(null);
        userSecurity.findUnique.mockResolvedValue({
            requireLoginApproval: false,
            newDeviceGraceDays: 0
        });
        const challenged = { ...SIGNED_IN, user: { id: "user-1", twoFactorEnabled: true } };
        for (const path of [
            "/two-factor/disable",
            "/passkey/generate-register-options",
            "/change-email"
        ]) {
            const refusal = await refuseProtectedEndpoint(authFor(challenged), post(path));
            expect(refusal?.status, path).toBe(403);
        }
    });

    it("never stands in front of the challenge that finishes a sign-in", async () => {
        sessionState.findUnique.mockResolvedValue({
            approval: "pending",
            lockedAt: null,
            stepUp: null
        });
        for (const path of [
            "/two-factor/verify-totp",
            "/two-factor/verify-otp",
            "/sign-out",
            "/get-session"
        ]) {
            expect(await refuseProtectedEndpoint(authFor(SIGNED_IN), post(path)), path).toBeNull();
        }
    });
});

describe("the way a backup code opened to register a key", () => {
    const registered = (status: number, body: unknown) =>
        new Response(JSON.stringify(body), {
            status,
            headers: { "content-type": "application/json" }
        });

    it("is closed by the server once a key is registered, for every session of the account", async () => {
        passkey.findUnique.mockResolvedValue({ userId: "user-1" });
        await closeKeyRecovery(
            post("/passkey/verify-registration"),
            registered(200, { id: "key-1" })
        );
        expect(passkey.findUnique).toHaveBeenCalledWith({
            where: { id: "key-1" },
            select: { userId: true }
        });
        expect(sessionState.updateMany).toHaveBeenCalledWith({
            where: { userId: "user-1", keyRecoveryAt: { not: null } },
            data: { keyRecoveryAt: null }
        });
    });

    it("stays as it was when nothing was registered", async () => {
        await closeKeyRecovery(
            post("/passkey/verify-registration"),
            registered(400, { code: "FAILED" })
        );
        await closeKeyRecovery(
            post("/passkey/generate-register-options"),
            registered(200, { id: "key-1" })
        );
        expect(sessionState.updateMany).not.toHaveBeenCalled();
    });
});
