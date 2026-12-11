/**
 * Leaving advanced protection needs a session opened with a passkey.
 *
 * Sessions open before the owner enrolled keep working on purpose, so one taken
 * before then still holds the account. With the password or a mailbox code it
 * could prove itself and switch protection off; the passkey sign-in is what it
 * cannot add.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const proveStepUp = vi.fn(async () => ({}));
const setAdvancedProtection = vi.fn(async () => undefined);
const sessionOpenedWithPasskey = vi.fn(async () => false);
const passkeyCount = vi.fn(async () => 2);

vi.mock("@polaris/db", () => ({ prisma: { passkey: { count: passkeyCount } } }));
vi.mock("@/lib/session", () => ({
    requireUser: async () => ({ id: "user-1", sessionId: "session-1" })
}));
vi.mock("@/lib/device-grace", () => ({ newDeviceRefusal: async () => null }));
vi.mock("@/lib/audit-service", () => ({ recordAudit: vi.fn(async () => undefined) }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/i18n/request", () => ({ getTranslations: async () => (key: string) => key }));
vi.mock("@/app/(app)/account/security/action-messages", () => ({
    localized: async (result: unknown) => result
}));
vi.mock("@/lib/step-up", async (original) => ({
    ...(await original<typeof import("@/lib/step-up")>()),
    proveStepUp
}));
vi.mock("@/lib/step-up-grant", () => ({
    grantStepUp: vi.fn(),
    stepUpRemainingMs: vi.fn(),
    STEP_UP_PURPOSES: []
}));
vi.mock("@/lib/auth", () => ({ auth: {} }));
vi.mock("@polaris/auth", () => ({
    ADVANCED_PROTECTION_MIN_PASSKEYS: 2,
    sessionOpenedWithPasskey,
    setAdvancedProtection,
    setPolarLockdown: vi.fn()
}));

const { setAdvancedProtectionAction } =
    await import("../../src/app/(app)/account/security/advanced-actions");

const proof = { proof: "email", code: "123456" };

beforeEach(() => {
    vi.clearAllMocks();
    sessionOpenedWithPasskey.mockResolvedValue(false);
});

describe("leaving advanced protection", () => {
    it("is refused from a session opened without a passkey, whatever proof it offers", async () => {
        expect(await setAdvancedProtectionAction({ on: false, proof })).toEqual({
            error: "advanced.leaveNeedsPasskey"
        });
        expect(sessionOpenedWithPasskey).toHaveBeenCalledWith("session-1");
        expect(proveStepUp).not.toHaveBeenCalled();
        expect(setAdvancedProtection).not.toHaveBeenCalled();
    });

    it("goes through from a session opened with a passkey", async () => {
        sessionOpenedWithPasskey.mockResolvedValue(true);
        expect(await setAdvancedProtectionAction({ on: false, proof })).toEqual({});
        expect(setAdvancedProtection).toHaveBeenCalledWith("user-1", false);
    });

    it("does not ask for a passkey session to enroll", async () => {
        expect(await setAdvancedProtectionAction({ on: true, proof })).toEqual({});
        expect(sessionOpenedWithPasskey).not.toHaveBeenCalled();
        expect(setAdvancedProtection).toHaveBeenCalledWith("user-1", true);
    });
});
