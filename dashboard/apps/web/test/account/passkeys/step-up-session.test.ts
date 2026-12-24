/**
 * The web side of the passkey step-up: the challenge is bound to the real
 * session in hand and to the address the request arrived on, never to an
 * identity the caller names - so an administrator viewing another account
 * proves nothing for it - and a refusal reads as what to do next.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const session = vi.hoisted(() => ({ resolveSession: vi.fn() }));
const ceremony = vi.hoisted(() => vi.fn());
const authPkg = vi.hoisted(() => ({
    issuePasskeyStepUp: vi.fn(),
    verifyPasskeyStepUp: vi.fn(),
    passkeysUsableHere: vi.fn()
}));
const rateLimit = vi.hoisted(() => vi.fn());

vi.mock("next/headers", () => ({ headers: async () => new Headers({ host: "polaris.example" }) }));
vi.mock("@/lib/auth", () => ({ passkeyCeremony: ceremony }));
vi.mock("@/lib/session", () => session);
vi.mock("@/lib/rate-limit-service", () => ({ rateLimit }));
vi.mock("@/lib/i18n/reader-words", () => ({
    readerWords: vi.fn(async () => (key: string) => key)
}));
vi.mock("@polaris/auth", () => authPkg);

const { passkeyStepUpChallenge, provePasskeyStepUp, passkeyStepUpAvailable } =
    await import("@/lib/passkey-step-up");

const HERE = { rpID: "polaris.example", origins: ["https://polaris.example"] };
const assertion = {
    id: "cred",
    rawId: "cred",
    type: "public-key" as const,
    response: { clientDataJSON: "e30", authenticatorData: "AA", signature: "AA" }
};

beforeEach(() => {
    vi.clearAllMocks();
    session.resolveSession.mockResolvedValue({ id: "u1", sessionId: "s1" });
    ceremony.mockResolvedValue(HERE);
    rateLimit.mockResolvedValue({ ok: true, retryAfterMs: 0 });
    authPkg.issuePasskeyStepUp.mockResolvedValue({ challenge: "c" });
});

describe("issuing", () => {
    it("binds the challenge to the real session and the purpose", async () => {
        expect(await passkeyStepUpChallenge("u1", "device-security")).toEqual({
            options: { challenge: "c" }
        });
        expect(authPkg.issuePasskeyStepUp).toHaveBeenCalledWith(
            { userId: "u1", sessionId: "s1", purpose: "device-security" },
            HERE,
            undefined
        );
    });

    it("issues nothing for an account the session does not belong to", async () => {
        session.resolveSession.mockResolvedValue({ id: "admin", sessionId: "s9" });
        expect(await passkeyStepUpChallenge("u1", "device-security")).toEqual({
            error: "known.notAWayToConfirm"
        });
        expect(authPkg.issuePasskeyStepUp).not.toHaveBeenCalled();
    });

    it("issues nothing on an address that cannot hold a passkey", async () => {
        ceremony.mockResolvedValue(null);
        expect(await passkeyStepUpChallenge("u1", "device-security")).toEqual({
            error: "known.passkeyNoneHere"
        });
        expect(await passkeyStepUpAvailable("u1")).toBe(false);
    });

    it("counts passkeys under every relying party the address answers to", async () => {
        ceremony.mockResolvedValue({ ...HERE, rpIDs: ["polaris.example", "eu.polaris.example"] });
        authPkg.passkeysUsableHere.mockResolvedValue(1);
        expect(await passkeyStepUpAvailable("u1")).toBe(true);
        expect(authPkg.passkeysUsableHere).toHaveBeenCalledWith("u1", [
            "polaris.example",
            "eu.polaris.example"
        ]);
    });

    it("stops issuing once the account asked too often", async () => {
        rateLimit.mockResolvedValue({ ok: false, retryAfterMs: 120_000 });
        expect(await passkeyStepUpChallenge("u1", "device-security")).toEqual({
            error: "errors.tooManyAttempts"
        });
        expect(authPkg.issuePasskeyStepUp).not.toHaveBeenCalled();
    });
});

describe("checking", () => {
    it("checks against this session's challenge for the purpose", async () => {
        authPkg.verifyPasskeyStepUp.mockResolvedValue({ ok: true, passkeyId: "pk1" });
        expect(await provePasskeyStepUp("u1", "lockdown", assertion)).toEqual({ passkeyId: "pk1" });
        expect(authPkg.verifyPasskeyStepUp).toHaveBeenCalledWith(
            { userId: "u1", sessionId: "s1", purpose: "lockdown" },
            HERE,
            assertion
        );
    });

    it.each([
        ["disabled", "known.passkeyTurnedOff"],
        ["no-challenge", "known.passkeyStartAgain"],
        ["expired", "known.passkeyStartAgain"],
        ["unknown", "known.passkeyNotAsked"],
        ["failed", "known.passkeyNotVerified"]
    ])("reads a %s refusal as what to do next", async (reason, sentence) => {
        authPkg.verifyPasskeyStepUp.mockResolvedValue({ ok: false, reason });
        expect(await provePasskeyStepUp("u1", "lockdown", assertion)).toEqual({ error: sentence });
    });

    it("refuses an assertion sent from a session of another account", async () => {
        session.resolveSession.mockResolvedValue({ id: "u2", sessionId: "s2" });
        expect(await provePasskeyStepUp("u1", "lockdown", assertion)).toEqual({
            error: "known.notAWayToConfirm"
        });
        expect(authPkg.verifyPasskeyStepUp).not.toHaveBeenCalled();
    });
});
