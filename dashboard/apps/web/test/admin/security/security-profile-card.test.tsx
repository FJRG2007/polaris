// @vitest-environment jsdom

/**
 * The security profile card in Admin > Security: the three profiles compared
 * side by side from the table the server enforces, a raise saved as it is, a
 * lowering asked through the risk dialog first, and Maximum held back - with the
 * reason and the button that fixes it - for an administrator who holds no key.
 */

import { MessagesWrapper } from "../../setup/i18n";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

vi.mock("@/app/(app)/account/step-up-actions", () => ({ proveStepUpAction: async () => ({}) }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn(), push: vi.fn() }) }));
const save = vi.hoisted(() =>
    vi.fn(async (_input: unknown): Promise<{ error?: string; ok?: string }> => ({ ok: "Saved." }))
);
vi.mock("@/app/(app)/admin/security/profile-actions", () => ({ saveSecurityProfileAction: save }));

const { SecurityProfileCard } = await import("@/app/(app)/admin/security/security-profile-card");

afterEach(() => {
    cleanup();
    save.mockClear();
});

function draw(
    current: "off" | "basic" | "reinforced" | "maximum" | "hardened" | "lockdown" = "off",
    ownKey = true,
    alwaysAsk = false
) {
    return render(
        <MessagesWrapper>
            <SecurityProfileCard current={current} ownKey={ownKey} alwaysAsk={alwaysAsk} />
        </MessagesWrapper>
    );
}

const option = (name: string) => screen.getByRole("radio", { name: new RegExp(`^${name}`) });

describe("the comparison", () => {
    it("shows every profile with the windows the server keeps", () => {
        draw();
        expect(option("Basic")).toBeTruthy();
        expect(option("Reinforced")).toBeTruthy();
        expect(option("Maximum")).toBeTruthy();
        expect(option("Hardened")).toBeTruthy();
        expect(option("Lockdown")).toBeTruthy();
        // Custom is the account's own; the instance only picks a preset.
        expect(screen.queryByRole("radio", { name: /^Custom/ })).toBeNull();
        // Lockdown remembers no device.
        expect(screen.getAllByText("Never").length).toBe(1);
        expect(screen.getByText("30 days")).toBeTruthy();
        expect(screen.getAllByText("12 hours").length).toBe(2);
        expect(screen.getAllByText("Covered by the passkey").length).toBe(3);
        expect(screen.getAllByText("New sign-ins").length).toBe(5);
        expect(screen.getByText(/Nobody is signed out/)).toBeTruthy();
    });
});

describe("saving", () => {
    it("saves a raise as it is", async () => {
        draw("off");
        fireEvent.click(option("Reinforced"));
        fireEvent.click(screen.getByRole("button", { name: "Save" }));
        await waitFor(() => expect(save).toHaveBeenCalledTimes(1));
        expect(save.mock.calls[0]![0]).toEqual({
            level: "reinforced",
            alwaysAsk: false,
            acceptRisk: false
        });
    });

    it("asks for the risk before a lowering", async () => {
        draw("maximum");
        fireEvent.click(option("Basic"));
        fireEvent.click(screen.getByRole("button", { name: "Save" }));
        expect(save).not.toHaveBeenCalled();
        expect(screen.getByText("Lower the instance's security?")).toBeTruthy();
    });

    it("keeps Save off until something changes", () => {
        draw("basic");
        expect((screen.getByRole("button", { name: "Save" }) as HTMLButtonElement).disabled).toBe(
            true
        );
    });
});

describe("an administrator with no key", () => {
    it("cannot pick Maximum, is told why and where to fix it", () => {
        draw("off", false);
        expect(option("Maximum").getAttribute("aria-disabled")).toBe("true");
        fireEvent.click(option("Maximum"));
        expect(option("Maximum").getAttribute("aria-checked")).toBe("false");
        expect(option("Hardened").getAttribute("aria-disabled")).toBe("true");
        expect(option("Lockdown").getAttribute("aria-disabled")).toBe("true");
        expect(option("Reinforced").getAttribute("aria-disabled")).toBe("false");
        expect(screen.getByRole("link", { name: "Add a passkey" }).getAttribute("href")).toBe(
            "/account/security/passkeys"
        );
    });
});

describe("always asking for the second step", () => {
    const toggle = () => screen.getByRole("switch", { name: "Always ask for the second step" });

    it("is saved on its own, and every card then says remembered devices never skip it", async () => {
        draw("basic");
        expect(screen.getByText("30 days")).toBeTruthy();
        fireEvent.click(toggle());
        expect(screen.getAllByText("Never").length).toBe(5);
        expect(screen.queryByText("30 days")).toBeNull();
        fireEvent.click(screen.getByRole("button", { name: "Save" }));
        await waitFor(() => expect(save).toHaveBeenCalledTimes(1));
        expect(save.mock.calls[0]![0]).toEqual({
            level: "basic",
            alwaysAsk: true,
            acceptRisk: false
        });
    });

    it("asks for the risk before turning it off", () => {
        draw("basic", true, true);
        expect(toggle().getAttribute("aria-checked")).toBe("true");
        fireEvent.click(toggle());
        fireEvent.click(screen.getByRole("button", { name: "Save" }));
        expect(save).not.toHaveBeenCalled();
        expect(screen.getByText("Lower the instance's security?")).toBeTruthy();
    });

    it("explains every line, and the switch, behind an info icon reachable by tap and keyboard", async () => {
        draw();
        // Six lines in each of the five cards, and the switch.
        expect(screen.getAllByRole("button", { name: /^What ".+" means$/ }).length).toBe(31);
        expect(screen.queryByRole("tooltip")).toBeNull();
        const session = screen.getAllByRole("button", {
            name: 'What "Sign in again after" means'
        })[0]!;
        fireEvent.click(session);
        const tip = await screen.findByRole("tooltip");
        expect(tip.textContent).toContain("How long you stay signed in on a device");
        // Explaining a line does not pick the card it sits in.
        expect(save).not.toHaveBeenCalled();
        expect(option("Basic").getAttribute("aria-checked")).toBe("false");
        fireEvent.click(session);
        await waitFor(() => expect(screen.queryByRole("tooltip")).toBeNull());
        fireEvent.click(
            screen.getAllByRole("button", {
                name: 'What "Sensitive actions ask again after" means'
            })[0]!
        );
        expect((await screen.findByRole("tooltip")).textContent).toContain(
            "changing your password"
        );
    });
});
