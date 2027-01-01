/**
 * Saving the instance's sign-in rules: turning the second step off is refused
 * unless the administrator accepted the risk, and recorded - who and when - when
 * they did; requiring a phone is refused while no code could confirm one.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";
import { INSTANCE_SECURITY_DEFAULTS, type InstanceSecurityPolicy } from "@polaris/core";

const state = vi.hoisted(() => ({
    stored: null as unknown as InstanceSecurityPolicy,
    senderReady: true,
    setInstanceSecurity: vi.fn(async (_policy: unknown) => {}),
    recordAudit: vi.fn(async (_entry: unknown) => {}),
    proven: true
}));

vi.mock("@/lib/second-person/service", () => ({ secondPerson: async () => null }));
vi.mock("@/lib/session", () => ({ requireAdmin: async () => ({ id: "admin-1", isAdmin: true }) }));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.mock("@/lib/step-up-gate", () => ({
    stepUpRefusal: async (_user: unknown, purpose: string) =>
        state.proven ? null : { error: `confirm:${purpose}`, stepUp: true }
}));
vi.mock("@/lib/i18n/request", () => ({ getTranslations: async () => (key: string) => key }));
vi.mock("@/lib/audit-service", () => ({ recordAudit: state.recordAudit }));
vi.mock("@polaris/db", () => ({ prisma: { passkey: { count: vi.fn(async () => 1) } } }));
vi.mock("@/lib/messaging/code-senders", () => ({
    phoneSenderReady: async () => state.senderReady
}));
vi.mock("@/lib/instance-security", () => ({
    getInstanceSecurity: async () => state.stored,
    setInstanceSecurity: state.setInstanceSecurity
}));

const { saveInstanceSecurityAction } = await import("@/app/(app)/admin/security/actions");

function form(overrides: Record<string, unknown> = {}) {
    const { secondFactorRiskAccepted: _, ...policy } = state.stored;
    return { ...policy, ...overrides };
}

beforeEach(() => {
    state.stored = { ...INSTANCE_SECURITY_DEFAULTS };
    state.senderReady = true;
    state.proven = true;
    state.setInstanceSecurity.mockClear();
    state.recordAudit.mockClear();
});

describe("turning the second step off", () => {
    it("is refused without the risk accepted", async () => {
        expect(await saveInstanceSecurityAction(form({ requireSecondFactor: false }))).toEqual({
            error: "security.errors.riskNotAccepted"
        });
        expect(state.setInstanceSecurity).not.toHaveBeenCalled();
    });

    it("records who accepted it and when, in the policy and the audit log", async () => {
        const result = await saveInstanceSecurityAction(
            form({ requireSecondFactor: false, acceptRisk: true })
        );
        expect(result).toEqual({ ok: "security.saved" });
        const saved = state.setInstanceSecurity.mock.calls[0]![0] as InstanceSecurityPolicy;
        expect(saved.requireSecondFactor).toBe(false);
        expect(saved.secondFactorRiskAccepted?.by).toBe("admin-1");
        expect(Number.isNaN(Date.parse(saved.secondFactorRiskAccepted!.at))).toBe(false);
        expect(state.recordAudit).toHaveBeenCalledWith(
            expect.objectContaining({
                actorId: "admin-1",
                metadata: expect.objectContaining({
                    requireSecondFactor: false,
                    secondFactorRiskAccepted: true
                })
            })
        );
    });

    it("never takes the acceptance from the request", async () => {
        await saveInstanceSecurityAction({
            ...form({ requireSecondFactor: false, acceptRisk: true }),
            secondFactorRiskAccepted: { by: "somebody-else", at: "2020-01-01T00:00:00.000Z" }
        });
        const saved = state.setInstanceSecurity.mock.calls[0]![0] as InstanceSecurityPolicy;
        expect(saved.secondFactorRiskAccepted?.by).toBe("admin-1");
    });

    it("keeps the acceptance on record when something else is saved while it is off", async () => {
        const accepted = { by: "admin-0", at: "2026-11-01T00:00:00.000Z" };
        state.stored = {
            ...INSTANCE_SECURITY_DEFAULTS,
            requireSecondFactor: false,
            secondFactorRiskAccepted: accepted
        };
        expect(await saveInstanceSecurityAction(form({ requireLoginApproval: true }))).toEqual({
            ok: "security.saved"
        });
        const saved = state.setInstanceSecurity.mock.calls[0]![0] as InstanceSecurityPolicy;
        expect(saved.secondFactorRiskAccepted).toEqual(accepted);
    });

    it("clears the acceptance once the requirement is back on", async () => {
        state.stored = {
            ...INSTANCE_SECURITY_DEFAULTS,
            requireSecondFactor: false,
            secondFactorRiskAccepted: { by: "admin-0", at: "2026-11-01T00:00:00.000Z" }
        };
        await saveInstanceSecurityAction(form({ requireSecondFactor: true }));
        const saved = state.setInstanceSecurity.mock.calls[0]![0] as InstanceSecurityPolicy;
        expect(saved.secondFactorRiskAccepted).toBeNull();
    });
});

describe("requiring a phone", () => {
    it("saves and audits the requirement", async () => {
        expect(await saveInstanceSecurityAction(form({ requirePhone: true }))).toEqual({
            ok: "security.saved"
        });
        const saved = state.setInstanceSecurity.mock.calls[0]![0] as InstanceSecurityPolicy;
        expect(saved.requirePhone).toBe(true);
        expect(state.recordAudit).toHaveBeenCalledWith(
            expect.objectContaining({ metadata: expect.objectContaining({ requirePhone: true }) })
        );
    });

    it("is refused while no WhatsApp sender could confirm a number", async () => {
        state.senderReady = false;
        expect(await saveInstanceSecurityAction(form({ requirePhone: true }))).toEqual({
            error: "security.phone.noChannel"
        });
        expect(state.setInstanceSecurity).not.toHaveBeenCalled();
    });

    it("can still be turned off, or kept on, while the sender is down", async () => {
        state.senderReady = false;
        state.stored = { ...INSTANCE_SECURITY_DEFAULTS, requirePhone: true };
        expect(await saveInstanceSecurityAction(form({ requireLoginApproval: true }))).toEqual({
            ok: "security.saved"
        });
        // Turning it off lowers a protection, so it asks for the risk like any other.
        expect(
            await saveInstanceSecurityAction(form({ requirePhone: false, acceptRisk: true }))
        ).toEqual({ ok: "security.saved" });
    });
});

describe("lowering any security default", () => {
    const raised = () => ({
        ...INSTANCE_SECURITY_DEFAULTS,
        challengeConnectionSignIn: true,
        requireLoginApproval: true,
        requirePhishingResistant: "everyone" as const
    });

    it("asks for the risk in words for every protection turned off or weakened", async () => {
        for (const change of [
            { requireSecondFactor: false },
            { challengeConnectionSignIn: false },
            { requireLoginApproval: false },
            { requirePhishingResistant: "admins" }
        ]) {
            state.stored = raised();
            expect(await saveInstanceSecurityAction(form(change))).toEqual({
                error: "security.errors.riskNotAccepted"
            });
        }
        expect(state.setInstanceSecurity).not.toHaveBeenCalled();
    });

    it("then asks for the administrator's second factor before saving", async () => {
        state.stored = raised();
        state.proven = false;
        expect(
            await saveInstanceSecurityAction(
                form({ requireLoginApproval: false, acceptRisk: true })
            )
        ).toEqual({
            error: "confirm:lower-security",
            stepUp: true
        });
        expect(state.setInstanceSecurity).not.toHaveBeenCalled();
    });

    it("saves with both, and the audit entry says the risk was accepted", async () => {
        state.stored = raised();
        const result = await saveInstanceSecurityAction(
            form({ requireLoginApproval: false, acceptRisk: true })
        );
        expect(result.error).toBeUndefined();
        expect(state.setInstanceSecurity).toHaveBeenCalledTimes(1);
        expect(state.recordAudit).toHaveBeenCalledWith(
            expect.objectContaining({
                metadata: expect.objectContaining({ lowered: true, riskAccepted: true })
            })
        );
    });

    it("never asks for anything when a protection is raised", async () => {
        state.proven = false;
        const result = await saveInstanceSecurityAction(form({ requireLoginApproval: true }));
        expect(result.error).toBeUndefined();
    });
});
