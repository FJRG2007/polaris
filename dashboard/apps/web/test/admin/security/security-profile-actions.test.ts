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
    ownKeys: 1,
    proven: true,
    writes: [] as (string | null)[],
    recordAudit: vi.fn(async (_entry: unknown) => {})
}));

vi.mock("@/lib/session", () => ({ requireAdmin: async () => ({ id: "admin-1", sessionId: "s1", isAdmin: true }) }));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.mock("@/lib/i18n/request", () => ({ getTranslations: async () => (key: string) => key }));
vi.mock("@/lib/audit-service", () => ({ recordAudit: state.recordAudit }));
vi.mock("@/lib/step-up-gate", () => ({
    stepUpRefusal: async (_user: unknown, purpose: string) =>
        state.proven ? null : { error: `confirm:${purpose}`, stepUp: true }
}));
vi.mock("@polaris/db", () => ({ prisma: { passkey: { count: vi.fn(async () => state.ownKeys) } } }));
vi.mock("@polaris/auth", () => ({ readAccountSecurityProfile: async () => null }));
vi.mock("@/lib/setting-store", () => ({
    getSetting: async () => state.stored,
    setSetting: async (_key: string, value: string | null) => {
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
    state.ownKeys = 1;
    state.proven = true;
    state.writes = [];
    state.recordAudit.mockClear();
});

describe("raising the profile", () => {
    it("saves without asking for a proof, stamped with when it was chosen", async () => {
        state.proven = false;
        expect(await saveSecurityProfileAction({ level: "reinforced" })).toEqual({ ok: "security.saved" });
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

    it("does not move the moment when the level is already in force", async () => {
        stored("basic");
        expect(await saveSecurityProfileAction({ level: "basic" })).toEqual({ ok: "security.saved" });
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

it("refuses a level it does not know", async () => {
    expect(await saveSecurityProfileAction({ level: "paranoid" })).toEqual({
        error: "security.errors.checkForm"
    });
    expect(state.writes).toEqual([]);
});
