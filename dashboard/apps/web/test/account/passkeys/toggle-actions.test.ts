/**
 * Turning a passkey off and on from Account > Security. Each change spends a
 * fresh proof minted for that passkey alone - its own assertion or another way
 * the account confirms - and nothing a step-up window holds stands in for it.
 * Turning one off is held to the floor of passkeys the account must keep on,
 * before any proof is spent.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const ID = "0190a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b";

const db = vi.hoisted(() => ({
    passkey: { findFirst: vi.fn(), count: vi.fn() }
}));
const authPkg = vi.hoisted(() => ({
    ADVANCED_PROTECTION_MIN_PASSKEYS: 2,
    confirmAccountPassword: vi.fn(),
    removePasskeyAboveFloor: vi.fn(),
    setPasskeyDisabled: vi.fn()
}));
const proveStepUp = vi.hoisted(() => vi.fn());
const passkeyFloor = vi.hoisted(() => vi.fn());
const passkeyStepUpChallenge = vi.hoisted(() => vi.fn());
const recordAudit = vi.hoisted(() => vi.fn());

vi.mock("@polaris/db", () => ({ prisma: db }));
vi.mock("@polaris/auth", () => authPkg);
vi.mock("@/lib/auth", () => ({ auth: {} }));
vi.mock("@/lib/session", () => ({
    requireUser: vi.fn(async () => ({ id: "u1", sessionId: "s1" }))
}));
vi.mock("@/lib/device-grace", () => ({ newDeviceRefusal: vi.fn(async () => null) }));
vi.mock("@/lib/step-up-gate", () => ({ stepUpRefusal: vi.fn(async () => null) }));
vi.mock("@/lib/i18n/request", () => ({ getTranslations: vi.fn(async () => (key: string) => key) }));
vi.mock("@/lib/audit-service", () => ({ recordAudit }));
vi.mock("@/lib/passkey-floor", () => ({ passkeyFloor }));
vi.mock("@/lib/passkey-step-up", () => ({ passkeyStepUpChallenge }));
vi.mock("@/lib/passkey-directory", () => ({ listUserPasskeys: vi.fn() }));
vi.mock("@/lib/passkey-announce", () => ({ announceNewPasskey: vi.fn() }));
vi.mock("@/lib/chat/e2ee/opaque-password", () => ({ withPasswordOrProof: vi.fn() }));
vi.mock("@/lib/step-up", async () => {
    const { stepUpProofSchema } = await import("@polaris/core");
    return { anyStepUpProofSchema: stepUpProofSchema, proveStepUp };
});

const { setPasskeyEnabledAction, passkeyToggleChallengeAction } =
    await import("@/app/(app)/account/security/passkey-actions");

const assertion = {
    id: "cred-a",
    rawId: "cred-a",
    type: "public-key",
    response: { clientDataJSON: "e30", authenticatorData: "AA", signature: "AA" }
};
const passkeyProof = { proof: "passkey", response: assertion };

beforeEach(() => {
    vi.clearAllMocks();
    db.passkey.findFirst.mockResolvedValue({ disabledAt: null, id: ID });
    db.passkey.count.mockResolvedValue(3);
    passkeyFloor.mockResolvedValue({ floor: 0, advanced: false });
    proveStepUp.mockResolvedValue({});
    authPkg.setPasskeyDisabled.mockResolvedValue("changed");
});

describe("turning a passkey off or on", () => {
    it("spends a fresh proof minted for this passkey, then turns it off", async () => {
        expect(
            await setPasskeyEnabledAction({ passkeyId: ID, enabled: false, proof: passkeyProof })
        ).toEqual({});
        expect(proveStepUp).toHaveBeenCalledWith("u1", `passkey-toggle:${ID}`, passkeyProof);
        expect(authPkg.setPasskeyDisabled).toHaveBeenCalledWith("u1", ID, true, 0);
        expect(recordAudit).toHaveBeenCalledWith(
            expect.objectContaining({ action: "account.passkey.disabled", targetId: ID })
        );
    });

    it("turns a disabled passkey back on with another way to confirm", async () => {
        db.passkey.findFirst.mockResolvedValue({ disabledAt: new Date(), id: ID });
        const code = { proof: "totp", code: "123456" };
        expect(
            await setPasskeyEnabledAction({ passkeyId: ID, enabled: true, proof: code })
        ).toEqual({});
        expect(proveStepUp).toHaveBeenCalledWith("u1", `passkey-toggle:${ID}`, code);
        expect(authPkg.setPasskeyDisabled).toHaveBeenCalledWith("u1", ID, false, 0);
        expect(recordAudit).toHaveBeenCalledWith(
            expect.objectContaining({ action: "account.passkey.enabled" })
        );
    });

    it("changes nothing when the proof is refused", async () => {
        proveStepUp.mockResolvedValue({ error: "That passkey could not be verified. Try again." });
        expect(
            await setPasskeyEnabledAction({ passkeyId: ID, enabled: false, proof: passkeyProof })
        ).toEqual({
            error: "That passkey could not be verified. Try again."
        });
        expect(authPkg.setPasskeyDisabled).not.toHaveBeenCalled();
    });

    it("refuses a change with no proof at all, whatever step-up window is open", async () => {
        expect(await setPasskeyEnabledAction({ passkeyId: ID, enabled: false })).toEqual({
            error: "errors.unreadable"
        });
        expect(proveStepUp).not.toHaveBeenCalled();
        expect(authPkg.setPasskeyDisabled).not.toHaveBeenCalled();
    });

    it("refuses a malformed assertion before checking anything", async () => {
        const forged = { proof: "passkey", response: { ...assertion, type: "password" } };
        expect(
            await setPasskeyEnabledAction({ passkeyId: ID, enabled: false, proof: forged })
        ).toEqual({
            error: "errors.unreadable"
        });
        expect(proveStepUp).not.toHaveBeenCalled();
    });

    it("keeps the passkeys the instance requires on, without spending the proof", async () => {
        passkeyFloor.mockResolvedValue({ floor: 1, advanced: false });
        db.passkey.count.mockResolvedValue(1);
        expect(
            await setPasskeyEnabledAction({ passkeyId: ID, enabled: false, proof: passkeyProof })
        ).toEqual({
            error: "errors.lastRequiredPasskeyOn"
        });
        expect(proveStepUp).not.toHaveBeenCalled();
    });

    it("refuses when a racing change took the account to its floor", async () => {
        passkeyFloor.mockResolvedValue({ floor: 2, advanced: true });
        authPkg.setPasskeyDisabled.mockResolvedValue("floor");
        expect(
            await setPasskeyEnabledAction({ passkeyId: ID, enabled: false, proof: passkeyProof })
        ).toEqual({
            error: "errors.advancedProtectionKeysOn"
        });
        expect(recordAudit).not.toHaveBeenCalled();
    });

    it("refuses a passkey that is not this account's", async () => {
        db.passkey.findFirst.mockResolvedValue(null);
        expect(
            await setPasskeyEnabledAction({ passkeyId: ID, enabled: false, proof: passkeyProof })
        ).toEqual({
            error: "errors.passkeyGone"
        });
        expect(proveStepUp).not.toHaveBeenCalled();
    });
});

describe("the challenge only that passkey can answer", () => {
    it("is issued for the passkey being changed, on this change's purpose", async () => {
        passkeyStepUpChallenge.mockResolvedValue({ options: { challenge: "c" } });
        expect(await passkeyToggleChallengeAction(ID)).toEqual({ options: { challenge: "c" } });
        expect(passkeyStepUpChallenge).toHaveBeenCalledWith("u1", `passkey-toggle:${ID}`, {
            passkeyId: ID
        });
    });

    it("is not issued for a passkey of another account", async () => {
        db.passkey.findFirst.mockResolvedValue(null);
        expect(await passkeyToggleChallengeAction(ID)).toEqual({ error: "errors.passkeyGone" });
        expect(passkeyStepUpChallenge).not.toHaveBeenCalled();
    });
});
