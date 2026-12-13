// @vitest-environment jsdom

/**
 * The levels above Maximum and Custom on Account > Security: Lockdown says it
 * remembers no device and asks for two keys before it can be picked; Custom
 * opens on the rules in force, shows which rules the instance locks and why,
 * and saves exactly the rules on screen. Advanced protection is part of the
 * card, and leaving it is held for a passkey sign-in.
 */

import { MessagesWrapper } from "../setup/i18n";
import { afterEach, describe, expect, it, vi } from "vitest";
import { NO_PROFILE_RULES, SECURITY_PROFILE_RULES } from "@polaris/core";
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
    effective: "maximum",
    effectiveRules: SECURITY_PROFILE_RULES.maximum,
    instance: "off",
    floor: NO_PROFILE_RULES,
    fromInstance: false,
    sessionPredates: false,
    hasTwoFactor: true,
    hasPasskey: true,
    passkeys: 1,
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

const option = (name: string) => screen.getByRole("radio", { name: new RegExp(`^${name}`) });

describe("the levels above Maximum", () => {
    it("lists Hardened and Lockdown, and Lockdown remembers no device", () => {
        draw();
        expect(option("Hardened")).toBeTruthy();
        expect(option("Lockdown")).toBeTruthy();
        expect(option("Custom")).toBeTruthy();
        expect(screen.getAllByText("Never").length).toBe(1);
    });

    it("holds Lockdown back until there are two passkeys, and says so", () => {
        draw();
        expect(option("Hardened").getAttribute("aria-disabled")).toBe("false");
        expect(option("Lockdown").getAttribute("aria-disabled")).toBe("true");
        expect(
            screen.getByText("Add at least 2 passkeys first, so losing one never locks you out.")
        ).toBeTruthy();
    });

    it("saves Lockdown once there are two", async () => {
        draw({ passkeys: 2 });
        fireEvent.click(option("Lockdown"));
        fireEvent.click(screen.getByRole("button", { name: "Save" }));
        await waitFor(() => expect(save).toHaveBeenCalledTimes(1));
        expect(save.mock.calls[0]![0]).toEqual({ level: "lockdown" });
    });
});

describe("Custom", () => {
    it("opens on the rules in force and saves what is on screen", async () => {
        draw();
        expect(screen.queryByText("Your rules")).toBeNull();
        fireEvent.click(option("Custom"));
        expect(screen.getByText("Your rules")).toBeTruthy();
        const passkey = screen.getByRole("switch", {
            name: "Sign in with a passkey or security key"
        });
        expect(passkey.getAttribute("aria-checked")).toBe("true");
        // Nothing changed yet: the same rules as Maximum.
        expect((screen.getByRole("button", { name: "Save" }) as HTMLButtonElement).disabled).toBe(
            false
        );
        fireEvent.click(passkey);
        fireEvent.click(screen.getByRole("button", { name: "Save" }));
        await waitFor(() => expect(save).toHaveBeenCalledTimes(1));
        expect(save.mock.calls[0]![0]).toEqual({
            level: "custom",
            rules: { ...SECURITY_PROFILE_RULES.maximum, phishingResistant: false }
        });
    });

    it("locks what the instance's profile sets, and says why", () => {
        draw({
            instance: "maximum",
            floor: SECURITY_PROFILE_RULES.maximum,
            fromInstance: true
        });
        fireEvent.click(option("Custom"));
        const passkey = screen.getByRole("switch", {
            name: "Sign in with a passkey or security key"
        });
        expect((passkey as HTMLButtonElement).disabled).toBe(true);
        expect(
            screen.getAllByText("This instance requires at least Maximum.").length
        ).toBeGreaterThan(0);
        // The remembered-device window and the session ceiling, both 12 hours under Maximum.
        expect(
            screen.getAllByText("Limited to 12 hours. This instance requires at least Maximum.")
                .length
        ).toBe(2);
    });

    it("brings the passkey requirement with advanced protection", () => {
        draw({
            passkeys: 2,
            effectiveRules: { ...SECURITY_PROFILE_RULES.basic },
            effective: "basic"
        });
        fireEvent.click(option("Custom"));
        const advanced = screen.getByRole("switch", { name: "Advanced protection" });
        fireEvent.click(advanced);
        const passkey = screen.getByRole("switch", {
            name: "Sign in with a passkey or security key"
        });
        expect(passkey.getAttribute("aria-checked")).toBe("true");
        expect((passkey as HTMLButtonElement).disabled).toBe(true);
    });
});

describe("advanced protection on the profile card", () => {
    const enrolled: Partial<SecurityProfileState> = {
        effective: "custom",
        effectiveRules: {
            ...SECURITY_PROFILE_RULES.basic,
            phishingResistant: true,
            advancedProtection: true
        },
        passkeys: 2
    };

    it("says it is on, and lands an account that enrolled earlier on Custom", () => {
        draw(enrolled);
        expect(screen.getByText(/Advanced protection is on/)).toBeTruthy();
        expect(option("Custom").getAttribute("aria-checked")).toBe("true");
    });

    it("holds every level without it until this session signed in with a passkey", () => {
        draw(enrolled);
        expect(option("Basic").getAttribute("aria-disabled")).toBe("true");
        expect(
            screen.getAllByText(
                "To turn off advanced protection, sign in again with a passkey or a security key."
            ).length
        ).toBeGreaterThan(0);
        cleanup();
        draw({ ...enrolled, passkeySession: true });
        expect(option("Basic").getAttribute("aria-disabled")).toBe("false");
    });
});
