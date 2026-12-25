// @vitest-environment jsdom

/**
 * Adding a passkey without naming it: the field opens on a guess, left alone no
 * name is sent (the server names the credential), and only a typed one is.
 */

import { MessagesWrapper } from "../../setup/i18n";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

const actions = vi.hoisted(() => ({
    confirmPasswordForPasskeyAction: vi.fn(async () => ({})),
    notePasskeyAddedAction: vi.fn(async () => undefined),
    removePasskeyAction: vi.fn(),
    passkeyNameTakenAction: vi.fn(async () => null),
    passkeyToggleChallengeAction: vi.fn(),
    setPasskeyEnabledAction: vi.fn()
}));
const addPasskey = vi.hoisted(() => vi.fn(async (_input: { name?: string }) => ({})));
vi.mock("@/app/oauth/passkey-place-actions", () => ({
    passkeyPlace: async () => ({ main: null, onMain: false, related: false })
}));
vi.mock("@/app/(app)/account/security/passkey-actions", () => actions);
vi.mock("@/lib/auth-client", () => ({ authClient: { passkey: { addPasskey } } }));
vi.mock("@/lib/password-proof-client", () => ({ passwordToSend: async (value: string) => value }));
vi.mock("@/lib/passkey-step-up-client", () => ({ passkeysSupported: () => true }));
vi.mock("@/components/shared-polls", () => ({ stepUpOptions: vi.fn() }));
vi.mock("@/app/(app)/account/step-up-actions", () => ({}));
vi.mock("@/components/use-step-up-gate", () => ({
    useStepUpGate: () => ({ run: vi.fn(), dialog: null })
}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: () => {} }) }));
vi.mock("@/components/confirm-dialog", () => ({ useConfirm: () => [async () => true, null] }));
vi.mock("@/app/(app)/account/list-actions", () => ({ listPasskeysPageAction: vi.fn() }));
vi.mock("@/components/relative-time", () => ({ RelativeTime: ({ iso }: { iso: string }) => iso }));

const { PasskeysCard } = await import("@/app/(app)/account/security/passkeys-card");

const CHROME =
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36";
const SUMMARY = { total: 0, enabled: 0, hosts: [], relatedHosts: [] };

beforeEach(() => {
    vi.spyOn(window.navigator, "userAgent", "get").mockReturnValue(CHROME);
    Object.defineProperty(window, "isSecureContext", { value: true, configurable: true });
});
afterEach(() => {
    cleanup();
    vi.clearAllMocks();
});

async function openDialog(): Promise<HTMLInputElement> {
    render(<PasskeysCard summary={SUMMARY} first={{ items: [], next: null }} />, {
        wrapper: MessagesWrapper
    });
    fireEvent.click(await screen.findByRole("button", { name: "Add passkey" }));
    return screen.getByLabelText("Passkey name") as HTMLInputElement;
}

async function submit() {
    fireEvent.change(screen.getByLabelText("Current password"), { target: { value: "secret" } });
    fireEvent.click(screen.getByRole("button", { name: "Continue" }));
    await waitFor(() => expect(addPasskey).toHaveBeenCalledTimes(1));
    return addPasskey.mock.calls[0]?.[0];
}

describe("naming a new passkey", () => {
    it("opens on the browser and system, and sends no name when left alone", async () => {
        const field = await openDialog();
        await waitFor(() => expect(field.value).toBe("Chrome on Windows"));
        expect((await submit())?.name).toBeUndefined();
        expect(actions.passkeyNameTakenAction).not.toHaveBeenCalled();
    });

    it("goes ahead with the field emptied", async () => {
        const field = await openDialog();
        fireEvent.change(field, { target: { value: "" } });
        expect(field.value).toBe("");
        expect((await submit())?.name).toBeUndefined();
    });

    it("sends the name somebody typed", async () => {
        const field = await openDialog();
        fireEvent.change(field, { target: { value: " Work laptop " } });
        expect((await submit())?.name).toBe("Work laptop");
    });
});
