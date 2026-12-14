// @vitest-environment jsdom

/**
 * The security profile card on Account > Security: six choices (five levels and
 * Custom), each one line with its rules behind "Details", no "No profile" and no
 * separate "always ask" switch. "New sign-ins" is one rule with three levels, the
 * second step reads as covered while a passkey is required, and the notice that
 * leaving the top level needs a passkey sign-in is said once, only while it holds.
 */

import { MessagesWrapper } from "../setup/i18n";
import { afterEach, describe, expect, it, vi } from "vitest";
import { NO_PROFILE_RULES, SECURITY_PROFILE_RULES } from "@polaris/core";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { SecurityProfileState } from "@/app/(app)/account/security/security-profile-card";

vi.mock("@/app/(app)/account/step-up-actions", () => ({ proveStepUpAction: async () => ({}) }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn(), push: vi.fn() }) }));
// The design-system select is a portal listbox jsdom cannot open; a native one
// with the same options and disabled states is what these tests drive.
vi.mock("@polaris/ui", async (original) => ({
    ...(await original<typeof import("@polaris/ui")>()),
    Select: ({
        value,
        onValueChange,
        options,
        disabled,
        "aria-label": label
    }: {
        value: string;
        onValueChange: (next: string) => void;
        options: { value: string; label: string; disabled?: boolean }[];
        disabled?: boolean;
        "aria-label"?: string;
    }) => (
        <select
            aria-label={label}
            value={value}
            disabled={disabled}
            onChange={(event) => onValueChange(event.target.value)}
        >
            {options.map((option) => (
                <option key={option.value} value={option.value} disabled={option.disabled}>
                    {option.label}
                </option>
            ))}
        </select>
    )
}));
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
    ownAlwaysAsk: false,
    noProfile: false
};

function draw(state: Partial<SecurityProfileState> = {}) {
    return render(
        <MessagesWrapper>
            <SecurityProfileCard state={{ ...BASE, ...state }} />
        </MessagesWrapper>
    );
}

const option = (name: string) => screen.getByRole("radio", { name: new RegExp(`^${name}`) });
const saveButton = () => screen.getByRole("button", { name: "Save" }) as HTMLButtonElement;
const newSignIns = () =>
    screen.getByRole("combobox", { name: "New sign-ins" }) as HTMLSelectElement;
const LEAVE =
    'To leave "Passkey only, no email recovery", sign in again with a passkey or a security key.';

describe("the choices", () => {
    it("offers five levels and Custom, with no 'No profile' and no always-ask switch", () => {
        draw();
        expect(screen.getAllByRole("radio").length).toBe(6);
        expect(screen.queryByText("No profile")).toBeNull();
        expect(screen.queryByRole("switch", { name: "Always ask for the second step" })).toBeNull();
    });

    it("keeps each level's rules behind Details, with one New sign-ins row and no advanced row", () => {
        draw();
        expect(screen.getAllByText("Details").length).toBe(6);
        expect(screen.queryByText("Advanced protection")).toBeNull();
        expect(screen.getAllByText("New sign-ins").length).toBe(6);
        // Lockdown is the top level of new sign-ins, the presets under it a passkey or less.
        expect(
            screen.getAllByText("Passkey only, no email recovery (2 passkeys kept)").length
        ).toBe(1);
        expect(screen.getAllByText("Never").length).toBe(1);
    });

    it("reads the second step as covered wherever a passkey is required", () => {
        draw();
        // Maximum, Hardened and Lockdown require a passkey; Custom holds Maximum's rules.
        expect(screen.getAllByText("Covered by the passkey").length).toBe(4);
        expect(screen.queryByText("Not required")).toBeNull();
    });

    it("holds Lockdown back until there are two passkeys, and saves it after", async () => {
        draw();
        expect(option("Lockdown").getAttribute("aria-disabled")).toBe("true");
        expect(
            screen.getByText("Add at least 2 passkeys first, so losing one never locks you out.")
        ).toBeTruthy();
        cleanup();
        draw({ passkeys: 2 });
        fireEvent.click(option("Lockdown"));
        fireEvent.click(saveButton());
        await waitFor(() => expect(save).toHaveBeenCalledTimes(1));
        expect(save.mock.calls[0]![0]).toEqual({ level: "lockdown" });
    });
});

describe("Custom", () => {
    it("sets new sign-ins with one control and saves the two stored rules", async () => {
        draw({ passkeys: 2 });
        fireEvent.click(option("Custom"));
        expect(newSignIns().value).toBe("passkey");
        fireEvent.change(newSignIns(), { target: { value: "advanced" } });
        fireEvent.click(saveButton());
        await waitFor(() => expect(save).toHaveBeenCalledTimes(1));
        expect(save.mock.calls[0]![0]).toEqual({
            level: "custom",
            rules: {
                ...SECURITY_PROFILE_RULES.maximum,
                phishingResistant: true,
                advancedProtection: true
            }
        });
    });

    it("says the second step is covered, and offers it again when a password may sign in", () => {
        draw();
        fireEvent.click(option("Custom"));
        const second = screen.getByRole("switch", { name: "Second step at sign-in" });
        expect(second.getAttribute("aria-checked")).toBe("true");
        expect((second as HTMLButtonElement).disabled).toBe(true);
        expect(
            screen.getByText("A passkey sign-in counts as both steps, so this is always met.")
        ).toBeTruthy();
        fireEvent.change(newSignIns(), { target: { value: "any" } });
        expect((second as HTMLButtonElement).disabled).toBe(false);
    });

    it("does not offer the top level with fewer than two passkeys", () => {
        draw();
        fireEvent.click(option("Custom"));
        const top = screen.getByRole("option", {
            name: "Passkey only, no email recovery (2 passkeys kept)"
        }) as HTMLOptionElement;
        expect(top.disabled).toBe(true);
    });

    it("locks what the instance's profile sets, and says why", () => {
        draw({ instance: "maximum", floor: SECURITY_PROFILE_RULES.maximum, fromInstance: true });
        fireEvent.click(option("Custom"));
        const any = screen.getByRole("option", {
            name: "Password or passkey"
        }) as HTMLOptionElement;
        expect(any.disabled).toBe(true);
        expect(
            screen.getAllByText("Limited to 12 hours. This instance requires at least Maximum.")
                .length
        ).toBe(2);
    });
});

describe("leaving the top level of new sign-ins", () => {
    const top: Partial<SecurityProfileState> = {
        effective: "custom",
        effectiveRules: {
            ...SECURITY_PROFILE_RULES.basic,
            phishingResistant: true,
            advancedProtection: true
        },
        passkeys: 2
    };

    it("says it once, holds the levels without it, and never under each option", () => {
        draw(top);
        expect(option("Custom").getAttribute("aria-checked")).toBe("true");
        // Custom is open, so the notice sits under its New sign-ins control.
        expect(screen.getAllByText(LEAVE).length).toBe(1);
        expect(option("Basic").getAttribute("aria-disabled")).toBe("true");
        expect(option("Lockdown").getAttribute("aria-disabled")).toBe("false");
        const passkeyOnly = screen.getByRole("option", {
            name: "Passkey only"
        }) as HTMLOptionElement;
        expect(passkeyOnly.disabled).toBe(true);
        fireEvent.click(option("Lockdown"));
        expect(screen.getAllByText(LEAVE).length).toBe(1);
    });

    it("says nothing once this session signed in with a passkey", () => {
        draw({ ...top, passkeySession: true });
        expect(screen.queryByText(LEAVE)).toBeNull();
        expect(option("Basic").getAttribute("aria-disabled")).toBe("false");
    });

    it("says nothing to an account not at the top level", () => {
        draw();
        expect(screen.queryByText(LEAVE)).toBeNull();
    });
});

describe("accounts that used 'No profile' or 'Always ask'", () => {
    it("shows an account with no profile on Custom with the rules it follows", () => {
        draw({ effective: "custom", effectiveRules: NO_PROFILE_RULES, noProfile: true });
        expect(option("Custom").getAttribute("aria-checked")).toBe("true");
        expect(
            screen.getByText(
                "No profile is set for your account, so Custom shows the rules it follows today. Pick a level to make signing in safer."
            )
        ).toBeTruthy();
        expect(saveButton().disabled).toBe(true);
    });

    it("carries an own 'always ask' as Never, and clears the flag on save", async () => {
        draw({
            effective: "custom",
            effectiveRules: { ...SECURITY_PROFILE_RULES.basic, trustedDeviceMs: 0 },
            ownAlwaysAsk: true
        });
        expect(saveButton().disabled).toBe(true);
        fireEvent.change(screen.getByRole("combobox", { name: "Sign in again after" }), {
            target: { value: String(8 * 60) }
        });
        fireEvent.click(saveButton());
        await waitFor(() => expect(save).toHaveBeenCalledTimes(1));
        expect(save.mock.calls[0]![0]).toEqual({
            level: "custom",
            rules: { ...SECURITY_PROFILE_RULES.basic, trustedDeviceMs: 0, sessionMaxMinutes: 480 },
            alwaysAsk: false
        });
    });

    it("shows every level as Never while the instance always asks, and leaves the flag out", async () => {
        draw({
            effective: "basic",
            effectiveRules: SECURITY_PROFILE_RULES.basic,
            instanceAlwaysAsk: true
        });
        expect(screen.getAllByText("Never").length).toBe(6);
        fireEvent.click(option("Reinforced"));
        fireEvent.click(saveButton());
        await waitFor(() => expect(save).toHaveBeenCalledTimes(1));
        expect(save.mock.calls[0]![0]).toEqual({ level: "reinforced" });
    });
});
