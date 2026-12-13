// @vitest-environment jsdom

/**
 * "Always ask for the second step" on Account > Security: the account can turn
 * it on for itself, and cannot turn it off while the instance has it on - the
 * switch says so instead of offering a change the server would ignore.
 */

import { MessagesWrapper } from "../setup/i18n";
import { NO_PROFILE_RULES, SECURITY_PROFILE_RULES } from "@polaris/core";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { SecurityProfileState } from "@/app/(app)/account/security/security-profile-card";

vi.mock("@/app/(app)/account/step-up-actions", () => ({ proveStepUpAction: async () => ({}) }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn(), push: vi.fn() }) }));
const save = vi.hoisted(() =>
    vi.fn(async (_input: unknown): Promise<{ error?: string; ok?: string }> => ({ ok: "Saved." }))
);
vi.mock("@/app/(app)/account/security/profile-actions", () => ({
    setOwnSecurityProfileAction: save
}));

const { SecurityProfileCard } = await import("@/app/(app)/account/security/security-profile-card");

afterEach(() => {
    cleanup();
    save.mockClear();
});

const BASE: SecurityProfileState = {
    effective: "basic",
    effectiveRules: SECURITY_PROFILE_RULES.basic,
    instance: "off",
    floor: NO_PROFILE_RULES,
    fromInstance: false,
    sessionPredates: false,
    hasTwoFactor: true,
    hasPasskey: false,
    passkeys: 0,
    minPasskeys: 2,
    passkeySession: false,
    instanceAlwaysAsk: false,
    ownAlwaysAsk: false
};

function draw(state: Partial<SecurityProfileState> = {}) {
    return render(
        <MessagesWrapper>
            <SecurityProfileCard state={{ ...BASE, ...state }} />
        </MessagesWrapper>
    );
}

const toggle = () => screen.getByRole("switch", { name: "Always ask for the second step" });

describe("always asking on one's own account", () => {
    it("turns on and saves with the profile left as it is", async () => {
        draw();
        fireEvent.click(toggle());
        // Every card, Custom included: five presets and Custom.
        expect(screen.getAllByText("Never").length).toBe(6);
        fireEvent.click(screen.getByRole("button", { name: "Save" }));
        await waitFor(() => expect(save).toHaveBeenCalledTimes(1));
        expect(save.mock.calls[0]![0]).toEqual({ level: "basic", alwaysAsk: true });
    });

    it("cannot be turned on without a second factor", () => {
        draw({ effective: "off", hasTwoFactor: false });
        expect((toggle() as HTMLButtonElement).disabled).toBe(true);
        expect(screen.getAllByText("Turn on two-step verification first.").length).toBeGreaterThan(
            0
        );
    });

    it("leaves it out of a profile change that did not touch it", async () => {
        draw({ instanceAlwaysAsk: true });
        fireEvent.click(screen.getByRole("radio", { name: /Reinforced/ }));
        fireEvent.click(screen.getByRole("button", { name: "Save" }));
        await waitFor(() => expect(save).toHaveBeenCalledTimes(1));
        expect(save.mock.calls[0]![0]).toEqual({ level: "reinforced" });
    });

    it("is on and cannot be changed while the instance asks every time", () => {
        draw({ instanceAlwaysAsk: true });
        expect(toggle().getAttribute("aria-checked")).toBe("true");
        expect((toggle() as HTMLButtonElement).disabled).toBe(true);
        expect(
            screen.getByText(
                "This instance asks for the second step at every sign-in, so it stays on."
            )
        ).toBeTruthy();
        expect((screen.getByRole("button", { name: "Save" }) as HTMLButtonElement).disabled).toBe(
            true
        );
    });
});
