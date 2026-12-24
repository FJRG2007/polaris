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
    ownRules: null as Record<string, unknown> | null,
    enrolled: false,
    passkeySession: false,
    requireSecondFactor: false,
    set: vi.fn(async (_userId: string, _level: string | null, _rules?: unknown) => {}),
    setAlwaysAsk: vi.fn(async (_userId: string, _on: boolean) => {}),
    setAdvanced: vi.fn(async (_userId: string, _on: boolean) => {})
}));

vi.mock("@/lib/session", () => ({
    requireUser: async () => ({ id: "user-1", sessionId: "s1", isAdmin: false })
}));
vi.mock("@/lib/instance-security", () => ({
    getInstanceSecurity: async () => ({
        requireSecondFactor: state.requireSecondFactor,
        requirePhishingResistant: "off"
    })
}));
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
vi.mock("@polaris/db", () => ({
    prisma: {
        passkey: { count: vi.fn(async () => state.keys) },
        userSecurity: {
            findUnique: vi.fn(async () => ({
                advancedProtectionAt: state.enrolled ? new Date(0) : null
            }))
        }
    }
}));
vi.mock("@/lib/setting-store", () => ({
    getSetting: async (key: string) =>
        key === "security.alwaysAskSecondStep" ? state.instanceAlwaysAsk : state.instance,
    setSetting: async () => {}
}));
const since = new Date("2026-11-01T00:00:00.000Z");
vi.mock("@polaris/auth", () => ({
    ADVANCED_PROTECTION_MIN_PASSKEYS: 2,
    readAccountSecurityProfile: async () =>
        state.own
            ? state.own === "custom"
                ? { level: "custom", since, rules: state.ownRules }
                : { level: state.own, since }
            : null,
    setAccountSecurityProfile: state.set,
    readAccountAlwaysAsk: async () => state.ownAlwaysAsk,
    setAccountAlwaysAsk: state.setAlwaysAsk,
    setAdvancedProtection: state.setAdvanced,
    sessionOpenedWithPasskey: async () => state.passkeySession,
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
    state.ownRules = null;
    state.enrolled = false;
    state.passkeySession = false;
    state.requireSecondFactor = false;
    state.set.mockClear();
    state.setAlwaysAsk.mockClear();
    state.setAdvanced.mockClear();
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

const MAXIMUM = {
    secondFactor: true,
    trustedDeviceMs: 12 * 60 * 60 * 1000,
    sessionMaxMinutes: 12 * 60,
    stepUpGrantMs: 60_000,
    reauthMs: 120_000,
    phishingResistant: true,
    advancedProtection: false
};

describe("the levels above Maximum", () => {
    it("stores Hardened with a key in place", async () => {
        expect(await setOwnSecurityProfileAction({ level: "hardened" })).toEqual({
            ok: "profile.saved"
        });
        expect(state.set).toHaveBeenCalledWith("user-1", "hardened");
        expect(state.setAdvanced).not.toHaveBeenCalled();
    });

    it("turns advanced protection on with Lockdown, which needs two keys and a fresh proof", async () => {
        expect(await setOwnSecurityProfileAction({ level: "lockdown" })).toEqual({
            error: "profile.needsKeys"
        });
        state.keys = 2;
        state.proven = false;
        expect(await setOwnSecurityProfileAction({ level: "lockdown" })).toEqual({
            error: "confirm:account-profile",
            stepUp: true
        });
        state.proven = true;
        expect(await setOwnSecurityProfileAction({ level: "lockdown" })).toEqual({
            ok: "profile.saved"
        });
        expect(state.set).toHaveBeenCalledWith("user-1", "lockdown");
        expect(state.setAdvanced).toHaveBeenCalledWith("user-1", true);
    });

    it("leaves advanced protection only from a session opened with a passkey", async () => {
        state.own = "lockdown";
        state.enrolled = true;
        state.keys = 2;
        expect(await setOwnSecurityProfileAction({ level: "maximum" })).toEqual({
            error: "profile.leaveAdvancedNeedsPasskey"
        });
        expect(state.set).not.toHaveBeenCalled();
        state.passkeySession = true;
        expect(await setOwnSecurityProfileAction({ level: "maximum" })).toEqual({
            ok: "profile.saved"
        });
        expect(state.set).toHaveBeenCalledWith("user-1", "maximum");
        expect(state.setAdvanced).toHaveBeenCalledWith("user-1", false);
    });

    it("holds an account that enrolled before profiles had it to the same rule", async () => {
        state.enrolled = true;
        state.keys = 2;
        expect(await setOwnSecurityProfileAction({ level: "basic" })).toEqual({
            error: "profile.leaveAdvancedNeedsPasskey"
        });
        // Keeping it, as Custom with it ticked, changes nothing it is held to.
        expect(
            await setOwnSecurityProfileAction({
                level: "custom",
                rules: { ...MAXIMUM, advancedProtection: true }
            })
        ).toEqual({ ok: "profile.saved" });
        expect(state.setAdvanced).not.toHaveBeenCalled();
    });
});

describe("Custom", () => {
    it("stores the rules as set, including never remembering a device", async () => {
        const rules = { ...MAXIMUM, trustedDeviceMs: 0 };
        expect(await setOwnSecurityProfileAction({ level: "custom", rules })).toEqual({
            ok: "profile.saved"
        });
        expect(state.set).toHaveBeenCalledWith("user-1", null, rules);
    });

    it("refuses a rule looser than the instance's profile", async () => {
        state.instance = JSON.stringify({ level: "maximum", since: since.toISOString() });
        const rules = { ...MAXIMUM, trustedDeviceMs: 7 * 24 * 60 * 60 * 1000 };
        expect(await setOwnSecurityProfileAction({ level: "custom", rules })).toEqual({
            error: "profile.customBelowInstance"
        });
        expect(state.set).not.toHaveBeenCalled();
    });

    it("refuses a remembered device while the instance asks every time", async () => {
        state.instanceAlwaysAsk = "true";
        expect(await setOwnSecurityProfileAction({ level: "custom", rules: MAXIMUM })).toEqual({
            error: "profile.customBelowInstance"
        });
        expect(
            await setOwnSecurityProfileAction({
                level: "custom",
                rules: { ...MAXIMUM, trustedDeviceMs: 0 }
            })
        ).toEqual({ ok: "profile.saved" });
    });

    it("cannot drop the second step where the instance requires one", async () => {
        state.requireSecondFactor = true;
        expect(
            await setOwnSecurityProfileAction({
                level: "custom",
                rules: { ...MAXIMUM, secondFactor: false }
            })
        ).toEqual({ error: "profile.customBelowInstance" });
    });

    it("refuses a value it does not offer, or no rules at all", async () => {
        for (const input of [
            { level: "custom" },
            { level: "custom", rules: { ...MAXIMUM, trustedDeviceMs: 1 } },
            {
                level: "custom",
                rules: { ...MAXIMUM, advancedProtection: true, phishingResistant: false }
            }
        ]) {
            expect(await setOwnSecurityProfileAction(input)).toEqual({
                error: "errors.unreadable"
            });
        }
        expect(state.set).not.toHaveBeenCalled();
    });

    it("asks for a fresh proof when a rule loosens", async () => {
        state.own = "maximum";
        state.proven = false;
        expect(
            await setOwnSecurityProfileAction({
                level: "custom",
                rules: { ...MAXIMUM, sessionMaxMinutes: 0 }
            })
        ).toEqual({ error: "confirm:account-profile", stepUp: true });
        expect(state.set).not.toHaveBeenCalled();
    });

    it("does nothing when the same rules are saved again", async () => {
        state.own = "custom";
        state.ownRules = { ...MAXIMUM };
        expect(await setOwnSecurityProfileAction({ level: "custom", rules: MAXIMUM })).toEqual({
            ok: "profile.saved"
        });
        expect(state.set).not.toHaveBeenCalled();
    });
});

describe("moving an own 'always ask' into Custom", () => {
    const rules = {
        secondFactor: true,
        trustedDeviceMs: 0,
        sessionMaxMinutes: 0,
        stepUpGrantMs: 120_000,
        reauthMs: 300_000,
        phishingResistant: false,
        advancedProtection: false
    };

    it("stores Custom with Never and clears the flag, with no fresh proof", async () => {
        state.ownAlwaysAsk = true;
        state.proven = false;
        expect(
            await setOwnSecurityProfileAction({ level: "custom", rules, alwaysAsk: false })
        ).toEqual({ ok: "profile.saved" });
        expect(state.set).toHaveBeenCalledWith("user-1", null, rules);
        expect(state.setAlwaysAsk).toHaveBeenCalledWith("user-1", false);
    });

    it("asks for the proof when the rules remember devices again", async () => {
        state.ownAlwaysAsk = true;
        state.proven = false;
        expect(
            await setOwnSecurityProfileAction({
                level: "custom",
                rules: { ...rules, trustedDeviceMs: 24 * 60 * 60 * 1000 },
                alwaysAsk: false
            })
        ).toEqual({ error: "confirm:account-profile", stepUp: true });
        expect(state.set).not.toHaveBeenCalled();
        expect(state.setAlwaysAsk).not.toHaveBeenCalled();
    });

    it("keeps the flag when an older screen changes the level alone", async () => {
        state.ownAlwaysAsk = true;
        state.proven = false;
        expect(await setOwnSecurityProfileAction({ level: "reinforced" })).toEqual({
            ok: "profile.saved"
        });
        expect(state.setAlwaysAsk).not.toHaveBeenCalled();
    });
});
