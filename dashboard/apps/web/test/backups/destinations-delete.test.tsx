// @vitest-environment jsdom

/** Deleting a destination dims its card until the server answers, and a refusal
 *  brings it back usable with the reason. */

import { MessagesWrapper } from "../setup/i18n";
import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";

let answer: (result: { error?: string }) => void = () => undefined;

vi.mock("@/app/(app)/server-options-actions", () => ({
    listServerOptionsAction: async () => ({ items: [], next: null }),
    mayAddServerAction: async () => false
}));
vi.mock("@/app/(app)/apps/backups/actions", () => ({
    createDestinationAction: vi.fn(),
    deleteDestinationAction: () => new Promise((resolve) => (answer = resolve)),
    moveCopiesAction: vi.fn(),
    setDefaultDestinationAction: vi.fn(),
    testDestinationAction: vi.fn()
}));

import { DestinationsPanel } from "@/app/(app)/apps/backups/destinations-panel";

describe("deleting a destination", () => {
    it("dims the card while it waits and restores it on refusal", async () => {
        render(
            <DestinationsPanel
                destinations={[
                    {
                        id: "nas",
                        name: "NAS",
                        kind: "connection",
                        basePath: "backups",
                        isDefault: false,
                        status: "active",
                        lastError: null,
                        lastCheckedAt: null,
                        via: null,
                        viaKind: null,
                        copyCount: 0,
                        movableCount: 0,
                        usedByPlans: 0,
                        storedBytes: 0
                    }
                ]}
                loading={false}
                onChanged={async () => undefined}
            />,
            { wrapper: MessagesWrapper }
        );
        const card = () => document.querySelector("[inert]");

        fireEvent.click(screen.getByTitle("Delete this destination"));
        const typed = screen.queryByRole("textbox");
        if (typed) fireEvent.change(typed, { target: { value: "NAS" } });
        const buttons = screen.getAllByRole("button", { name: /delete/i });
        fireEvent.click(buttons[buttons.length - 1]!);
        await waitFor(() => expect(card()).not.toBeNull());
        expect(card()!.className).toContain("opacity-60");

        answer({ error: "That destination is in use" });
        await waitFor(() => expect(card()).toBeNull());
        expect(screen.getByText("NAS")).toBeTruthy();
        expect(screen.getByText("That destination is in use")).toBeTruthy();
    });
});
