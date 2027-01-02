// @vitest-environment jsdom

/**
 * Connecting a variable group to a secret manager: what each one asks for, a saved
 * secret that need not be typed again, and what a group that follows one says.
 */

import { MessagesWrapper } from "../setup/i18n";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import type { SecretSourceView } from "@/lib/deploy/secret-sources/form";

const actions = vi.hoisted(() => ({
    secretSourceAction: vi.fn(),
    connectSecretSourceAction: vi.fn(),
    syncSecretSourceAction: vi.fn(),
    disconnectSecretSourceAction: vi.fn()
}));
vi.mock("@/app/(app)/apps/deploy/secret-source-actions", () => actions);

const { SecretSourceForm, SecretSourceLine } =
    await import("@/app/(app)/apps/deploy/secret-source");

const SOURCE: SecretSourceView = {
    kind: "vault",
    values: { address: "https://vault.example.com", mount: "secret", path: "shop" },
    redeploy: false,
    mine: true,
    keys: ["A", "B"],
    byHand: ["LOG_LEVEL"],
    unusable: [],
    syncedAt: "2026-12-31T10:00:00.000Z",
    problem: "denied"
};

beforeEach(() => {
    for (const action of Object.values(actions)) action.mockReset();
});
afterEach(cleanup);

it("connects once everything it asks for is there, and says why when it cannot", async () => {
    const user = userEvent.setup();
    const done = vi.fn();
    actions.connectSecretSourceAction.mockResolvedValueOnce({ error: "It refused." });
    actions.connectSecretSourceAction.mockResolvedValueOnce({ source: SOURCE });
    render(<SecretSourceForm groupId="g" source={null} onDone={done} />, { wrapper: MessagesWrapper });
    const connect = screen.getByRole("button", { name: "Connect" });
    await user.click(connect);
    expect(actions.connectSecretSourceAction).not.toHaveBeenCalled();
    await user.type(screen.getByLabelText(/Service token/), "test-token");
    await user.click(connect);
    expect((await screen.findByRole("alert")).textContent).toBe("It refused.");
    expect(done).not.toHaveBeenCalled();
    await user.click(connect);
    await waitFor(() => expect(done).toHaveBeenCalled());
    expect(actions.connectSecretSourceAction).toHaveBeenLastCalledWith({
        groupId: "g",
        kind: "doppler",
        values: { secret: "test-token" },
        redeploy: false
    });
});

it("keeps the saved secret until its address changes", async () => {
    const user = userEvent.setup();
    render(<SecretSourceForm groupId="g" source={SOURCE} onDone={() => undefined} />, {
        wrapper: MessagesWrapper
    });
    const save = screen.getByRole("button", { name: "Save" });
    expect(save.getAttribute("aria-disabled")).toBe("false");
    await user.type(screen.getByLabelText(/^Address/), "x");
    expect(save.getAttribute("aria-disabled")).toBe("true");
});

it("says what a group follows, what is wrong, and updates it on demand", async () => {
    const user = userEvent.setup();
    const changed = vi.fn();
    actions.secretSourceAction.mockResolvedValue({ source: SOURCE });
    actions.syncSecretSourceAction.mockResolvedValue({ source: { ...SOURCE, problem: null } });
    render(
        <SecretSourceLine groupId="g" canEdit onConnect={() => undefined} onChanged={changed} />,
        { wrapper: MessagesWrapper }
    );
    expect(await screen.findByText("HashiCorp Vault")).toBeTruthy();
    expect(screen.getByRole("status").textContent).toMatch(/refused/);
    expect(screen.getByText(/LOG_LEVEL/)).toBeTruthy();
    await user.click(screen.getByRole("button", { name: /Update now/ }));
    await waitFor(() => expect(changed).toHaveBeenCalled());
    expect(screen.queryByRole("status")).toBeNull();
});
