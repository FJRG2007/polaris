// @vitest-environment jsdom

/**
 * The passkeys table with a passkey turned off: drawn muted with its status and
 * when, offered to turn back on with that passkey itself first and the
 * account's other ways one click away, and the switch that would take the
 * account under its floor offered disabled with the reason.
 */

import { MessagesWrapper } from "../../setup/i18n";
import type { PasskeyView } from "@/lib/passkey-directory";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";

const actions = vi.hoisted(() => ({
    confirmPasswordForPasskeyAction: vi.fn(),
    notePasskeyAddedAction: vi.fn(),
    removePasskeyAction: vi.fn(),
    passkeyNameTakenAction: vi.fn(async () => null),
    passkeyToggleChallengeAction: vi.fn(),
    setPasskeyEnabledAction: vi.fn()
}));
vi.mock("@/app/oauth/passkey-place-actions", () => ({
    passkeyPlace: async () => ({ main: null, onMain: false, related: false })
}));
vi.mock("@/app/(app)/account/security/passkey-actions", () => actions);
const ceremony = vi.hoisted(() => ({
    assertWithPasskey: vi.fn(),
    passkeysSupported: vi.fn(() => true)
}));
vi.mock("@/lib/passkey-step-up-client", () => ceremony);
const polls = vi.hoisted(() => ({ stepUpOptions: vi.fn() }));
vi.mock("@/components/shared-polls", () => polls);
vi.mock("@/app/(app)/account/step-up-actions", () => ({
    sendStepUpCodeAction: vi.fn(async () => ({})),
    passkeyStepUpChallengeAction: vi.fn(),
    proveStepUpAction: vi.fn()
}));
vi.mock("@/components/use-step-up-gate", () => ({
    useStepUpGate: () => ({ run: (attempt: () => Promise<unknown>) => attempt(), dialog: null })
}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: () => {} }) }));
vi.mock("@/components/confirm-dialog", () => ({ useConfirm: () => [async () => true, null] }));
vi.mock("@/lib/auth-client", () => ({ authClient: {} }));
vi.mock("@/app/(app)/account/list-actions", () => ({ listPasskeysPageAction: vi.fn() }));
vi.mock("@/components/relative-time", () => ({ RelativeTime: ({ iso }: { iso: string }) => iso }));

const { PasskeysCard } = await import("@/app/(app)/account/security/passkeys-card");

function passkey(id: string, name: string, overrides: Partial<PasskeyView> = {}): PasskeyView {
    return {
        id,
        name,
        host: "localhost",
        hosts: ["localhost"],
        relatedHosts: [],
        browser: "Chrome",
        os: "Windows",
        ip: null,
        originSeenAt: null,
        addedAt: "2026-10-01T00:00:00.000Z",
        lastUsedAt: null,
        disabledAt: null,
        kind: "passkey",
        ...overrides
    };
}

const LAPTOP = passkey("0190a000-0000-7000-8000-000000000001", "Laptop");
const KEY = passkey("0190a000-0000-7000-8000-000000000002", "USB key", {
    disabledAt: "2026-11-02T00:00:00.000Z"
});
const SUMMARY = { total: 2, enabled: 1, hosts: ["localhost"], relatedHosts: [] };
const assertion = { id: "cred", rawId: "cred", type: "public-key", response: {} };

afterEach(() => {
    cleanup();
    vi.clearAllMocks();
    ceremony.passkeysSupported.mockReturnValue(true);
});

function row(name: string): HTMLElement {
    return screen.getByText(name, { selector: "p" }).closest("tr")!;
}

describe("a disabled passkey in the table", () => {
    it("is drawn muted, with its status and when it was disabled", () => {
        render(<PasskeysCard summary={SUMMARY} first={{ items: [LAPTOP, KEY], next: null }} />, {
            wrapper: MessagesWrapper
        });
        const disabled = row("USB key");
        expect(disabled.className).toContain("text-muted-foreground");
        expect(within(disabled).getAllByText("Disabled").length).toBeGreaterThan(0);
        expect(disabled.textContent).toContain("2026-11-02T00:00:00.000Z");
        expect(row("Laptop").className).not.toContain("text-muted-foreground");
        expect(within(disabled).getByRole("switch", { name: "Enable USB key" })).toBeTruthy();
        expect(within(row("Laptop")).getByRole("switch", { name: "Disable Laptop" })).toBeTruthy();
    });

    it("is turned back on with an assertion from that same passkey", async () => {
        actions.passkeyToggleChallengeAction.mockResolvedValue({ options: { challenge: "c" } });
        ceremony.assertWithPasskey.mockResolvedValue(assertion);
        actions.setPasskeyEnabledAction.mockResolvedValue({});
        render(<PasskeysCard summary={SUMMARY} first={{ items: [LAPTOP, KEY], next: null }} />, {
            wrapper: MessagesWrapper
        });

        fireEvent.click(screen.getByRole("switch", { name: "Enable USB key" }));
        fireEvent.click(await screen.findByRole("button", { name: "Confirm with USB key" }));

        await waitFor(() =>
            expect(actions.setPasskeyEnabledAction).toHaveBeenCalledWith({
                passkeyId: KEY.id,
                enabled: true,
                proof: { proof: "passkey", response: assertion }
            })
        );
        expect(actions.passkeyToggleChallengeAction).toHaveBeenCalledWith(KEY.id);
    });

    it("offers the account's other ways to confirm when that passkey is not at hand", async () => {
        polls.stepUpOptions.mockResolvedValue({
            choices: [{ proof: "totp", label: "Authenticator code", target: null, sends: false }]
        });
        actions.setPasskeyEnabledAction.mockResolvedValue({});
        render(<PasskeysCard summary={SUMMARY} first={{ items: [LAPTOP, KEY], next: null }} />, {
            wrapper: MessagesWrapper
        });

        fireEvent.click(screen.getByRole("switch", { name: "Enable USB key" }));
        fireEvent.click(await screen.findByRole("button", { name: "Use another way" }));
        const field = await screen.findByLabelText("Authenticator code");
        fireEvent.change(field, { target: { value: "123456" } });

        await waitFor(() =>
            expect(actions.setPasskeyEnabledAction).toHaveBeenCalledWith({
                passkeyId: KEY.id,
                enabled: true,
                proof: { proof: "totp", code: "123456" }
            })
        );
        expect(actions.passkeyToggleChallengeAction).not.toHaveBeenCalled();
    });

    it("shows the refusal and stays open when the proof is refused", async () => {
        actions.passkeyToggleChallengeAction.mockResolvedValue({ options: { challenge: "c" } });
        ceremony.assertWithPasskey.mockResolvedValue(assertion);
        actions.setPasskeyEnabledAction.mockResolvedValue({
            error: "That passkey could not be verified. Try again."
        });
        render(<PasskeysCard summary={SUMMARY} first={{ items: [LAPTOP, KEY], next: null }} />, {
            wrapper: MessagesWrapper
        });

        fireEvent.click(screen.getByRole("switch", { name: "Disable Laptop" }));
        fireEvent.click(await screen.findByRole("button", { name: "Confirm with Laptop" }));
        expect((await screen.findByRole("alert")).textContent).toContain("could not be verified");
    });
});

describe("the floor of passkeys that stay on", () => {
    it("offers turning off the last required passkey disabled, with the reason", () => {
        render(<PasskeysCard summary={SUMMARY} floor={1} />, { wrapper: MessagesWrapper });
        const off = within(row("Laptop")).getByRole("switch", {
            name: "Disable Laptop"
        }) as HTMLButtonElement;
        expect(off.disabled).toBe(true);
        expect(off.getAttribute("aria-checked")).toBe("true");
        expect(off.closest("span")!.title).toMatch(/Keep at least 1 passkey enabled/);
        // Turning the disabled one back on is never held.
        expect(
            (
                within(row("USB key")).getByRole("switch", {
                    name: "Enable USB key"
                }) as HTMLButtonElement
            ).disabled
        ).toBe(false);
    });
});
