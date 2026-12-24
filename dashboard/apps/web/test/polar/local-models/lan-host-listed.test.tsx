// @vitest-environment jsdom

/**
 * A network address the computer already looks on: Add stays off and the field
 * says why, with "Show it" on the address already listed.
 */

import { MessagesWrapper } from "../../setup/i18n";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";

const COMPUTER = {
    id: "00000000-0000-7000-8000-0000000000c1",
    name: "Desk computer",
    online: true,
    off: false,
    localModels: { lanHosts: ["192.168.1.20"], servers: [], install: null }
};

vi.mock("@/components/polar/computers/computer-actions", () => ({
    listComputersAction: async () => [COMPUTER],
    localInstallAction: async () => ({}),
    modelCatalogueAction: async () => ({}),
    setLanHostsAction: async () => ({})
}));

const { ComputerModels } = await import("@/app/(app)/polar/settings/local-models/computer-models");

beforeAll(() => {
    globalThis.ResizeObserver ??= class {
        observe() {}
        unobserve() {}
        disconnect() {}
    };
});

afterEach(() => cleanup());

describe("the LAN addresses field", () => {
    it("says an address is already listed instead of disabling Add silently", async () => {
        render(<ComputerModels />, { wrapper: MessagesWrapper });
        fireEvent.click(await screen.findByRole("button", { name: "Installed models" }));
        const dialog = within(screen.getByRole("dialog"));
        const field = dialog.getByPlaceholderText("192.168.1.20");
        fireEvent.change(field, { target: { value: " 192.168.1.20 " } });
        expect(dialog.getByText("Already on your list as 192.168.1.20.")).toBeTruthy();
        expect(dialog.getByRole("button", { name: "Add" }).getAttribute("aria-disabled")).toBe(
            "true"
        );
        fireEvent.click(dialog.getByRole("button", { name: "Show it" }));
        expect(document.activeElement?.tagName).not.toBe("BUTTON");
        expect(document.activeElement?.textContent).toContain("192.168.1.20");
        fireEvent.change(field, { target: { value: "192.168.1.21" } });
        expect(dialog.queryByText(/Already on your list/)).toBeNull();
        expect(dialog.getByRole("button", { name: "Add" }).getAttribute("aria-disabled")).toBe(
            "false"
        );
    });
});
