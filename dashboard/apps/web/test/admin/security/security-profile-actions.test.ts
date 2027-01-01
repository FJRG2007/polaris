/**
 * Setting the instance's security profile from Admin > Security. Raising it is a
 * plain save; lowering or turning it off needs the accepted risk and the
 * administrator's fresh proof; Maximum needs the administrator to hold a key.
 * Saving the level already in force keeps the moment it was chosen, so sessions
 * are never re-measured by a save that changed nothing.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
    stored: null as string | null,
    alwaysAsk: null as string | null,
    askWrites: [] as (string | null)[],
    ownKeys: 1,
    proven: true,
    writes: [] as (string | null)[],
    recordAudit: vi.fn(async (_entry: unknown) => {}),
    revokeEvery: vi.fn(async () => 0)
}));

vi.mock("@/lib/second-person/service", () => ({ secondPerson: async () => null }));
vi.mock("@/lib/session", () => ({
    requireAdmin: async () => ({ id: "admin-1", sessionId: "s1", isAdmin: true })
}));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.mock("@/lib/i18n/request", () => ({ getTranslations: async () => (key: string) => key }));
vi.mock("@/lib/audit-service", () => ({ recordAudit: state.recordAudit }));
vi.mock("@/lib/step-up-gate", () => ({
    stepUpRefusal: async (_user: unknown, purpose: string) =>
        state.proven ? null : { error: `confirm:${purpose}`, stepUp: true }
}));
vi.mock("@polaris/db", () => ({
    prisma: { passkey: { count: vi.fn(async () => state.ownKeys) } }
}));
vi.mock("@polaris/auth", () => ({
    readAccountSecurityProfile: async () => null,
    revokeEveryTrustedDevice: state.revokeEvery
}));
const ALWAYS_ASK = "security.alwaysAskSecondStep";
vi.mock("@/lib/setting-store", () => ({
    getSetting: async (key: string) => (key === ALWAYS_ASK ? state.alwaysAsk : state.stored),
    setSetting: async (key: string, value: string | null) => {
        if (key === ALWAYS_ASK) {
            state.askWrites.push(value);
            state.alwaysAsk = value;
            return;
        }
        state.writes.push(value);
        state.stored = value;
    }
}));

const { saveSecurityProfileAction } = await import("@/app/(app)/admin/security/profile-actions");

function stored(level: string, since = "2026-11-01T00:00:00.000Z") {
    state.stored = JSON.stringify({ level, since });
}

beforeEach(() => {
    state.stored = null;
    state.alwaysAsk = null;
    state.askWrites = [];
    state.ownKeys = 1;
    state.proven = true;
    state.writes = [];
    state.recordAudit.mockClear();
    state.revokeEvery.mockClear();
});

describe("raising the profile", () => {
    it("saves without asking for a proof, stamped with when it was chosen", async () => {
        state.proven = false;
        expect(await saveSecurityProfileAction({ level: "reinforced" })).toEqual({
            ok: "security.saved"
        });
        const saved = JSON.parse(state.writes[0]!) as { level: string; since: string };
        expect(saved.level).toBe("reinforced");
        expect(Date.now() - Date.parse(saved.since)).toBeLessThan(5000);
        expect(state.recordAudit).toHaveBeenCalledWith(
            expect.objectContaining({
                action: "instance.security.profile",
                metadata: { from: "off", to: "reinforced" }
            })
        );
    });

    it("refuses Maximum to an administrator who holds no key", async () => {
        state.ownKeys = 0;
        expect(await saveSecurityProfileAction({ level: "maximum" })).toEqual({
            error: "security.profile.needOwnKey"
        });
        expect(state.writes).toEqual([]);
    });

    it("refuses the levels above Maximum to an administrator who holds no key", async () => {
        state.ownKeys = 0;
        for (const level of ["hardened", "lockdown"]) {
            expect(await saveSecurityProfileAction({ level })).toEqual({
                error: "security.profile.needOwnKey"
            });
        }
        expect(state.writes).toEqual([]);
    });

    it("saves Lockdown and ends every remembered browser, since it remembers none", async () => {
        expect(await saveSecurityProfileAction({ level: "lockdown" })).toEqual({
            ok: "security.saved"
        });
        expect(JSON.parse(state.writes[0]!).level).toBe("lockdown");
        expect(state.revokeEvery).toHaveBeenCalledTimes(1);
    });

    it("leaves remembered browsers alone for a level that still remembers them", async () => {
        expect(await saveSecurityProfileAction({ level: "hardened" })).toEqual({
            ok: "security.saved"
        });
        expect(state.revokeEvery).not.toHaveBeenCalled();
    });

    it("never takes Custom, which only an account can hold", async () => {
        expect(await saveSecurityProfileAction({ level: "custom" })).toEqual({
            error: "security.errors.checkForm"
        });
        expect(state.writes).toEqual([]);
    });

    it("does not move the moment when the level is already in force", async () => {
        stored("basic");
        expect(await saveSecurityProfileAction({ level: "basic" })).toEqual({
            ok: "security.saved"
        });
        expect(state.writes).toEqual([]);
    });
});

describe("lowering the profile", () => {
    it("is refused without the risk accepted", async () => {
        stored("maximum");
        expect(await saveSecurityProfileAction({ level: "basic" })).toEqual({
            error: "security.errors.riskNotAccepted"
        });
        expect(state.writes).toEqual([]);
    });

    it("asks for the administrator's fresh proof", async () => {
        stored("reinforced");
        state.proven = false;
        expect(await saveSecurityProfileAction({ level: "off", acceptRisk: true })).toEqual({
            error: "confirm:lower-security",
            stepUp: true
        });
        expect(state.writes).toEqual([]);
    });

    it("turns it off once both are given", async () => {
        stored("reinforced");
        expect(await saveSecurityProfileAction({ level: "off", acceptRisk: true })).toEqual({
            ok: "security.saved"
        });
        expect(state.writes).toEqual([null]);
        expect(state.recordAudit).toHaveBeenCalledWith(
            expect.objectContaining({
                metadata: { from: "reinforced", to: "off", lowered: true, riskAccepted: true }
            })
        );
    });
});

describe("always asking for the second step", () => {
    it("turns on as a raise, with no proof, and leaves the profile alone", async () => {
        stored("basic");
        state.proven = false;
        expect(await saveSecurityProfileAction({ level: "basic", alwaysAsk: true })).toEqual({
            ok: "security.saved"
        });
        expect(state.askWrites).toEqual(["true"]);
        expect(state.writes).toEqual([]);
        expect(state.revokeEvery).toHaveBeenCalledOnce();
        expect(state.recordAudit).toHaveBeenCalledWith(
            expect.objectContaining({
                metadata: { from: "basic", to: "basic", alwaysAskSecondStep: true }
            })
        );
    });

    it("works with no profile at all", async () => {
        expect(await saveSecurityProfileAction({ level: "off", alwaysAsk: true })).toEqual({
            ok: "security.saved"
        });
        expect(state.askWrites).toEqual(["true"]);
    });

    it("turning off is a lowering: the risk first, then the fresh proof", async () => {
        state.alwaysAsk = "true";
        expect(await saveSecurityProfileAction({ level: "off", alwaysAsk: false })).toEqual({
            error: "security.errors.riskNotAccepted"
        });
        state.proven = false;
        expect(
            await saveSecurityProfileAction({ level: "off", alwaysAsk: false, acceptRisk: true })
        ).toEqual({
            error: "confirm:lower-security",
            stepUp: true
        });
        expect(state.askWrites).toEqual([]);
        state.proven = true;
        expect(
            await saveSecurityProfileAction({ level: "off", alwaysAsk: false, acceptRisk: true })
        ).toEqual({
            ok: "security.saved"
        });
        expect(state.askWrites).toEqual([null]);
    });

    it("is kept as stored by a save that does not send it", async () => {
        state.alwaysAsk = "true";
        expect(await saveSecurityProfileAction({ level: "reinforced" })).toEqual({
            ok: "security.saved"
        });
        expect(state.askWrites).toEqual([]);
        expect(state.alwaysAsk).toBe("true");
    });
});

it("refuses a level it does not know", async () => {
    expect(await saveSecurityProfileAction({ level: "paranoid" })).toEqual({
        error: "security.errors.checkForm"
    });
    expect(state.writes).toEqual([]);
});
