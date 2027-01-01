/**
 * Saving the security update schedule. Leaving a critical or high fix to wait
 * is refused without the administrator's acceptance of the risk, and recorded
 * with who accepted it; changing medium or low beside an accepted risk keeps
 * that acceptance rather than asking again.
 */

import * as core from "@polaris/core";
import { beforeEach, describe, expect, it, vi } from "vitest";

const stored = vi.hoisted(() => ({
    policy: null as unknown,
    auto: { mode: "quiet", at: "04:00" } as unknown,
    proven: true
}));
const saveAutoUpdatePolicy = vi.hoisted(() => vi.fn(async (_policy: unknown) => undefined));
const recordAudit = vi.hoisted(() => vi.fn(async () => undefined));
vi.mock("@/lib/second-person/service", () => ({ secondPerson: async () => null }));
vi.mock("@/lib/session", () => ({ requireAdmin: async () => ({ id: "admin-1", isAdmin: true }) }));
vi.mock("@/lib/i18n/request", () => ({ getTranslations: async () => (key: string) => key }));
vi.mock("@/lib/audit-service", () => ({ recordAudit }));
vi.mock("@/lib/update-changelog", () => ({
    DEFAULT_QUIET_HOUR: 4,
    getSecurityUpdatePolicy: async () =>
        (stored.policy ?? core.DEFAULT_SECURITY_UPDATE) as core.SecurityUpdatePolicy,
    saveSecurityUpdatePolicy: async (policy: unknown) => {
        stored.policy = policy;
    },
    quietHour: async () => 3,
    updateChangelog: vi.fn()
}));
vi.mock("@/lib/step-up-gate", () => ({
    stepUpRefusal: async (_user: unknown, purpose: string) =>
        stored.proven ? null : { error: `confirm:${purpose}`, stepUp: true }
}));
vi.mock("@/lib/update-watcher", () => ({
    getAutoUpdatePolicy: async () => stored.auto,
    saveAutoUpdatePolicy,
    startUpdate: vi.fn()
}));
vi.mock("@/lib/update-service", () => ({ getUpdateStatus: vi.fn(), resetUpdateStatus: vi.fn() }));
vi.mock("@/lib/update-source", () => ({ saveUpdateSource: vi.fn() }));
vi.mock("@/lib/update-report", () => ({ collectUpdateReport: vi.fn(), issueUrl: vi.fn() }));
vi.mock("@/lib/security/own-images", () => ({ ownVulnerabilities: vi.fn() }));
vi.mock("@/lib/legal/service", () => ({ setLegalContact: vi.fn() }));

const { saveAutoUpdateAction, saveSecurityUpdateAction, securityUpdatePolicyAction } =
    await import("@/app/(app)/admin/updates/actions");

const SAFE = { critical: "immediate", high: "immediate", medium: "off", low: "off" } as const;

beforeEach(() => {
    stored.policy = null;
    stored.auto = { mode: "quiet", at: "04:00" };
    stored.proven = true;
    saveAutoUpdatePolicy.mockClear();
    recordAudit.mockClear();
});

describe("saving how security fixes install", () => {
    it("saves every severity at the quiet hour only with the authorization, recorded with who", async () => {
        const quiet = { critical: "quiet", high: "quiet", medium: "quiet", low: "quiet" } as const;
        // Without the authorization it is refused, like any other wait.
        expect((await saveSecurityUpdateAction(quiet)).error).toBe(
            "settings.security.errors.riskNotAccepted"
        );
        const result = await saveSecurityUpdateAction({ ...quiet, acceptRisk: true });
        expect(result.policy).toMatchObject({ ...quiet, riskAccepted: { by: "admin-1" } });
        // What was stored reads back as saved, rather than as the default.
        expect(core.parseSecurityUpdatePolicy(JSON.stringify(stored.policy))).toMatchObject(quiet);
        // Going back to "immediately" never asks for anything.
        const back = await saveSecurityUpdateAction({
            ...quiet,
            critical: "immediate",
            high: "immediate"
        });
        expect(back.policy).toMatchObject({ critical: "immediate", riskAccepted: null });
    });

    it("saves medium and low freely", async () => {
        const result = await saveSecurityUpdateAction({ ...SAFE, medium: "quiet", low: "quiet" });
        expect(result.policy).toMatchObject({ medium: "quiet", low: "quiet", riskAccepted: null });
        expect(recordAudit).toHaveBeenCalledTimes(1);
    });

    it("refuses to leave a critical or high fix waiting without the risk accepted", async () => {
        for (const change of [{ critical: "off" }, { high: "quiet" }]) {
            const result = await saveSecurityUpdateAction({ ...SAFE, ...change });
            expect(result.error).toBe("settings.security.errors.riskNotAccepted");
        }
        expect(stored.policy).toBeNull();
    });

    it("records who accepted the risk, and when", async () => {
        const result = await saveSecurityUpdateAction({ ...SAFE, high: "off", acceptRisk: true });
        expect(result.policy?.high).toBe("off");
        expect(result.policy?.riskAccepted?.by).toBe("admin-1");
        expect(Date.parse(result.policy!.riskAccepted!.at)).not.toBeNaN();
    });

    it("keeps an accepted risk when only medium or low change", async () => {
        const first = await saveSecurityUpdateAction({ ...SAFE, high: "quiet", acceptRisk: true });
        const second = await saveSecurityUpdateAction({ ...SAFE, high: "quiet", low: "quiet" });
        expect(second.error).toBeUndefined();
        expect(second.policy?.riskAccepted).toEqual(first.policy?.riskAccepted);
    });

    it("drops the acceptance once critical and high install at once again", async () => {
        await saveSecurityUpdateAction({ ...SAFE, critical: "off", acceptRisk: true });
        const back = await saveSecurityUpdateAction(SAFE);
        expect(back.policy?.riskAccepted).toBeNull();
    });

    it("saves a daily time per severity, and keeps it when switched away and back", async () => {
        const daily = await saveSecurityUpdateAction({
            ...SAFE,
            low: "daily",
            times: { low: "23:15" }
        });
        expect(daily.policy).toMatchObject({ low: "daily", times: { low: "23:15" } });
        const away = await saveSecurityUpdateAction({ ...SAFE, low: "quiet" });
        expect(away.policy).toMatchObject({ low: "quiet", times: { low: "23:15" } });
        expect((await saveSecurityUpdateAction({ ...SAFE, low: "daily" })).policy?.times.low).toBe(
            "23:15"
        );
    });

    it("refuses a time that is not one", async () => {
        const result = await saveSecurityUpdateAction({
            ...SAFE,
            low: "daily",
            times: { low: "7pm" }
        });
        expect(result.error).toBe("settings.security.errors.invalid");
        expect(stored.policy).toBeNull();
    });

    it("asks for the risk to be accepted for a critical fix set to a daily time", async () => {
        const refused = await saveSecurityUpdateAction({
            ...SAFE,
            critical: "daily",
            times: { critical: "03:00" }
        });
        expect(refused.error).toBe("settings.security.errors.riskNotAccepted");
    });

    it("refuses what is not a schedule", async () => {
        expect((await saveSecurityUpdateAction({ ...SAFE, critical: "later" })).error).toBe(
            "settings.security.errors.invalid"
        );
        expect((await saveSecurityUpdateAction(null)).error).toBe(
            "settings.security.errors.invalid"
        );
    });

    it("reads back the policy with the quiet hour", async () => {
        expect(await securityUpdatePolicyAction()).toEqual({
            policy: core.DEFAULT_SECURITY_UPDATE,
            quietHour: 3
        });
    });
});

describe("lowering how updates install asks for a second factor", () => {
    it("refuses to leave a critical fix waiting until the administrator proves it is them", async () => {
        stored.proven = false;
        const result = await saveSecurityUpdateAction({
            ...SAFE,
            critical: "off",
            acceptRisk: true
        });
        expect(result).toEqual({ error: "confirm:lower-security", stepUp: true });
        expect(stored.policy).toBeNull();
    });
});

describe("turning automatic updates off", () => {
    it("is refused without the risk accepted", async () => {
        const result = await saveAutoUpdateAction({ mode: "off", at: "04:00" });
        expect(result.error).toBe("settings.autoUpdate.riskNotAccepted");
        expect(saveAutoUpdatePolicy).not.toHaveBeenCalled();
    });

    it("then asks for the administrator's second factor", async () => {
        stored.proven = false;
        const result = await saveAutoUpdateAction({ mode: "off", at: "04:00", acceptRisk: true });
        expect(result).toEqual({ error: "confirm:lower-security", stepUp: true });
        expect(saveAutoUpdatePolicy).not.toHaveBeenCalled();
    });

    it("saves with both and records it", async () => {
        const result = await saveAutoUpdateAction({ mode: "off", at: "04:00", acceptRisk: true });
        expect(result.policy).toEqual({ mode: "off", at: "04:00" });
        expect(saveAutoUpdatePolicy).toHaveBeenCalledWith({ mode: "off", at: "04:00" });
        expect(recordAudit).toHaveBeenCalledWith(
            expect.objectContaining({
                action: "system.auto-updates",
                metadata: { from: "quiet", to: "off", riskAccepted: true }
            })
        );
    });

    it("changes the schedule freely while updates stay on", async () => {
        stored.proven = false;
        const result = await saveAutoUpdateAction({ mode: "daily", at: "03:00" });
        expect(result.policy).toEqual({ mode: "daily", at: "03:00" });
    });
});
