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
    current: "off" | "basic" | "reinforced" | "maximum" = "off",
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
        expect(screen.getByText("30 days")).toBeTruthy();
        expect(screen.getAllByText("12 hours").length).toBe(2);
        expect(screen.getAllByText("Required").length).toBeGreaterThanOrEqual(4);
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
        expect(screen.getAllByText("Never").length).toBe(3);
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

    it("explains every line of the comparison in plain words", () => {
        draw();
        expect(screen.getAllByText("Sign in again after").length).toBe(4);
        expect(
            screen.getByText(
                "How long you stay signed in on a device before Polaris asks you to sign in again."
            )
        ).toBeTruthy();
    });
});
