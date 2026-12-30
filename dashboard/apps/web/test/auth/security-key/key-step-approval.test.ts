/**
 * Another device's approval is offered at the passkey step to everybody but a
 * Maximum security profile. Advanced protection was left out of the offer after
 * the gate itself had started accepting an approval (BUG-0509), so no request
 * could be sent and nothing was notified.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({ maximum: false, approver: true, asked: [] as unknown[] }));

vi.mock("@polaris/auth", () => ({
    advancedProtectionEnrolled: async () => true,
    securityProfileRequiresKey: async () => state.maximum
}));
vi.mock("@polaris/db", () => ({
    prisma: { sessionState: { findUnique: async () => ({ newDeviceRule: "passkey" }) } }
}));
vi.mock("@/lib/device-approval", () => ({
    canApproveFromBrowser: async (_user: string, options: unknown) => {
        state.asked.push(options);
        return state.approver;
    }
}));

const { approvalMeetsKeyStep } = await import("@/lib/key-step-approval");

describe("approvalMeetsKeyStep", () => {
    beforeEach(() => Object.assign(state, { maximum: false, approver: true, asked: [] }));

    it("offers it under advanced protection, to a device that used a key", async () => {
        expect(await approvalMeetsKeyStep("u1", "s1")).toBe(true);
        expect(state.asked).toEqual([{ exceptSessionId: "s1", needsKey: true }]);
    });

    it("never offers it to a Maximum security profile", async () => {
        state.maximum = true;
        expect(await approvalMeetsKeyStep("u1", "s1")).toBe(false);
    });

    it("has nothing to offer without a device that can answer", async () => {
        state.approver = false;
        expect(await approvalMeetsKeyStep("u1", "s1")).toBe(false);
    });
});
