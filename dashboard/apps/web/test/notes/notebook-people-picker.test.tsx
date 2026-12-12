// @vitest-environment jsdom

/**
 * A notebook's people are added through the one people picker: a pick grants
 * the notebook at once, and somebody already on it is not offered.
 */

import { MessagesWrapper } from "../setup/i18n";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";

const searchNotePeopleAction = vi.fn();
const grantSpaceAction = vi.fn(async (_input: unknown) => ({}));

vi.mock("next/navigation", () => ({
    useRouter: () => ({ push: () => undefined, refresh: () => undefined })
}));
vi.mock("@/lib/session", () => ({}));
vi.mock("@/lib/auth", () => ({}));
vi.mock("@/app/(app)/notes/actions", () => ({
    spaceAccessAction: async () => ({
        people: [{ userId: "bob", name: "Bob", email: "", role: "member", owner: false }],
        teams: [],
        eligibleTeams: []
    }),
    searchNotePeopleAction: (term: string) => searchNotePeopleAction(term),
    grantSpaceAction: (input: unknown) => grantSpaceAction(input),
    revokeSpaceAction: async () => ({})
}));
vi.mock("@/app/(app)/notes/notes-polls", () => ({}));
vi.mock("@/components/avatar", () => ({ Avatar: () => null }));

const { NotebookPeopleDialog } = await import("@/app/(app)/notes/notebook-dialogs");

afterEach(cleanup);
beforeEach(() => {
    vi.clearAllMocks();
    searchNotePeopleAction.mockResolvedValue({
        results: [
            { id: "bob", name: "Bob" },
            { id: "cy", name: "Cy" }
        ]
    });
});

describe("a notebook's people", () => {
    it("grants the person picked and does not offer somebody already on it", async () => {
        const user = userEvent.setup();
        render(<NotebookPeopleDialog spaceId="space-1" onOpenChange={() => undefined} />, {
            wrapper: MessagesWrapper
        });
        await screen.findByText("Bob");

        await user.type(screen.getByLabelText("Find somebody by name"), "xy");
        const cy = await screen.findByRole("option", { name: /Cy/ });
        expect(screen.queryByRole("option", { name: /Bob/ })).toBeNull();

        await user.click(cy);
        await waitFor(() =>
            expect(grantSpaceAction).toHaveBeenCalledWith({
                spaceId: "space-1",
                userId: "cy",
                role: "member"
            })
        );
    });
});
