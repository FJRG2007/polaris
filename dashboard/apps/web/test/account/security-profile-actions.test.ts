/**
 * An account choosing its own security profile from Account > Security. It can
 * raise itself above the instance's profile, never drop below it; lowering its
 * own asks for a fresh proof; raising needs the second factor (and, for Maximum,
 * a key) already in place so its own next sign-in is not held on a step it has
 * not prepared.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
    instance: null as string | null,
    own: null as string | null,
    twoFactor: true,
    keys: 1,
    proven: true,
    instanceAlwaysAsk: null as string | null,
    ownAlwaysAsk: false,
    set: vi.fn(async (_userId: string, _level: string | null) => {}),
    setAlwaysAsk: vi.fn(async (_userId: string, _on: boolean) => {})
}));

vi.mock("@/lib/session", () => ({ requireUser: async () => ({ id: "user-1", sessionId: "s1" }) }));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.mock("@/lib/i18n/request", () => ({ getTranslations: async () => (key: string) => key }));
vi.mock("@/lib/audit-service", () => ({ recordAudit: vi.fn(async () => {}) }));
vi.mock("@/lib/device-grace", () => ({ newDeviceRefusal: async () => null }));
vi.mock("@/app/(app)/account/security/action-messages", () => ({
    localized: async (value: unknown) => value
}));
vi.mock("@/lib/step-up-gate", () => ({
    stepUpRefusal: async (_user: unknown, purpose: string) =>
        state.proven ? null : { error: `confirm:${purpose}`, stepUp: true }
}));
vi.mock("@polaris/db", () => ({ prisma: { passkey: { count: vi.fn(async () => state.keys) } } }));
vi.mock("@/lib/setting-store", () => ({
    getSetting: async (key: string) =>
        key === "security.alwaysAskSecondStep" ? state.instanceAlwaysAsk : state.instance,
    setSetting: async () => {}
}));
const since = new Date("2026-11-01T00:00:00.000Z");
vi.mock("@polaris/auth", () => ({
    readAccountSecurityProfile: async () => (state.own ? { level: state.own, since } : null),
    setAccountSecurityProfile: state.set,
    readAccountAlwaysAsk: async () => state.ownAlwaysAsk,
    setAccountAlwaysAsk: state.setAlwaysAsk,
    twoFactorEnabled: async () => state.twoFactor
}));

const { setOwnSecurityProfileAction } =
    await import("@/app/(app)/account/security/profile-actions");

beforeEach(() => {
    state.instance = null;
    state.own = null;
    state.twoFactor = true;
    state.keys = 1;
    state.proven = true;
    state.instanceAlwaysAsk = null;
    state.ownAlwaysAsk = false;
    state.set.mockClear();
    state.setAlwaysAsk.mockClear();
});

describe("raising one's own profile", () => {
    it("stores the level above the instance's", async () => {
        state.instance = JSON.stringify({ level: "basic", since: since.toISOString() });
        expect(await setOwnSecurityProfileAction({ level: "reinforced" })).toEqual({
            ok: "profile.saved"
        });
        expect(state.set).toHaveBeenCalledWith("user-1", "reinforced");
    });

    it("needs the second factor in place first", async () => {
        state.twoFactor = false;
        expect(await setOwnSecurityProfileAction({ level: "basic" })).toEqual({
            error: "profile.needsSecondFactor"
        });
        expect(state.set).not.toHaveBeenCalled();
    });

    it("needs a key in place for Maximum", async () => {
        state.keys = 0;
        expect(await setOwnSecurityProfileAction({ level: "maximum" })).toEqual({
            error: "profile.needsKey"
        });
        expect(state.set).not.toHaveBeenCalled();
    });
});

describe("going below", () => {
    it("is refused under the instance's profile", async () => {
        state.instance = JSON.stringify({ level: "reinforced", since: since.toISOString() });
        expect(await setOwnSecurityProfileAction({ level: "basic" })).toEqual({
            error: "profile.belowInstance"
        });
        expect(state.set).not.toHaveBeenCalled();
    });

    it("asks for a fresh proof to lower one's own", async () => {
        state.own = "maximum";
        state.proven = false;
        expect(await setOwnSecurityProfileAction({ level: "off" })).toEqual({
            error: "confirm:account-profile",
            stepUp: true
        });
        expect(state.set).not.toHaveBeenCalled();
    });

    it("clears one's own choice back to the instance's once proved", async () => {
        state.instance = JSON.stringify({ level: "basic", since: since.toISOString() });
        state.own = "maximum";
        expect(await setOwnSecurityProfileAction({ level: "basic" })).toEqual({
            ok: "profile.saved"
        });
        expect(state.set).toHaveBeenCalledWith("user-1", null);
    });
});

describe("always asking for the second step on one's own account", () => {
    it("turns on without a proof and leaves the profile alone", async () => {
        state.proven = false;
        expect(await setOwnSecurityProfileAction({ level: "off", alwaysAsk: true })).toEqual({
            ok: "profile.saved"
        });
        expect(state.setAlwaysAsk).toHaveBeenCalledWith("user-1", true);
        expect(state.set).not.toHaveBeenCalled();
    });

    it("asks for a fresh proof to turn it off", async () => {
        state.ownAlwaysAsk = true;
        state.proven = false;
        expect(await setOwnSecurityProfileAction({ level: "off", alwaysAsk: false })).toEqual({
            error: "confirm:account-profile",
            stepUp: true
        });
        expect(state.setAlwaysAsk).not.toHaveBeenCalled();
        state.proven = true;
        expect(await setOwnSecurityProfileAction({ level: "off", alwaysAsk: false })).toEqual({
            ok: "profile.saved"
        });
        expect(state.setAlwaysAsk).toHaveBeenCalledWith("user-1", false);
    });

    it("cannot be changed while the instance asks every time", async () => {
        state.instanceAlwaysAsk = "true";
        expect(await setOwnSecurityProfileAction({ level: "off", alwaysAsk: false })).toEqual({
            ok: "profile.saved"
        });
        expect(await setOwnSecurityProfileAction({ level: "off", alwaysAsk: true })).toEqual({
            ok: "profile.saved"
        });
        expect(state.setAlwaysAsk).not.toHaveBeenCalled();
    });

    it("needs the second factor in place to turn on", async () => {
        state.twoFactor = false;
        expect(await setOwnSecurityProfileAction({ level: "off", alwaysAsk: true })).toEqual({
            error: "profile.needsSecondFactor"
        });
        expect(state.setAlwaysAsk).not.toHaveBeenCalled();
    });

    it("can still be turned off without a second factor", async () => {
        state.twoFactor = false;
        state.ownAlwaysAsk = true;
        expect(await setOwnSecurityProfileAction({ level: "off", alwaysAsk: false })).toEqual({
            ok: "profile.saved"
        });
        expect(state.setAlwaysAsk).toHaveBeenCalledWith("user-1", false);
    });

    it("is kept as stored by a save that does not send it", async () => {
        state.ownAlwaysAsk = true;
        expect(await setOwnSecurityProfileAction({ level: "basic" })).toEqual({
            ok: "profile.saved"
        });
        expect(state.setAlwaysAsk).not.toHaveBeenCalled();
        expect(state.set).toHaveBeenCalledWith("user-1", "basic");
    });
});
