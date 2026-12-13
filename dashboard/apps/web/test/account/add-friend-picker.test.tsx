// @vitest-environment jsdom

/**
 * Adding a friend goes through the one people picker: what matches is offered
 * as it is typed and a pick sends the request, while somebody already a friend
 * is not offered again and Enter still asks by the exact handle typed.
 */

import { MessagesWrapper } from "../setup/i18n";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";

const searchPeopleAction = vi.fn();
const requestFriendAction = vi.fn(async (_id: string, _note?: string) => ({}));
const requestFriendByUsernameAction = vi.fn(async (_handle: string, _note?: string) => ({
    said: "Sent."
}));

vi.mock("next/navigation", () => ({
    useRouter: () => ({ push: () => undefined, refresh: () => undefined })
}));
vi.mock("@/lib/session", () => ({}));
vi.mock("@/lib/auth", () => ({}));
vi.mock("@/app/(app)/account/privacy/actions", () => ({
    removeFriendAction: async () => ({}),
    respondToRequestAction: async () => ({}),
    requestFriendAction: (id: string, note?: string) => requestFriendAction(id, note),
    requestFriendByUsernameAction: (handle: string, note?: string) =>
        requestFriendByUsernameAction(handle, note),
    searchPeopleAction: (term: string) => searchPeopleAction(term)
}));
vi.mock("@/app/(app)/account/account-polls", () => ({
    friendsPage: async () => ({ items: [], cursor: null }),
    friendRequests: async () => ({ requests: [] })
}));
vi.mock("@/components/notifications/notifications-provider", () => ({
    useNotificationFeed: () => ({ items: [] })
}));
vi.mock("@/components/avatar", () => ({ Avatar: () => null }));

const { FriendsView } = await import("@/app/(app)/account/friends/friends-view");

afterEach(cleanup);
beforeEach(() => {
    vi.clearAllMocks();
    searchPeopleAction.mockResolvedValue({
        results: [
            { id: "bob", name: "Bob" },
            { id: "cy", name: "Cy" }
        ],
        withheld: 0
    });
});

async function openAdd() {
    const user = userEvent.setup();
    render(
        <FriendsView
            friends={[{ id: "bob", name: "Bob", contact: "@bob" }]}
            requests={[]}
            more={null}
        />,
        {
            wrapper: MessagesWrapper
        }
    );
    await user.click(screen.getByRole("button", { name: "Add friend" }));
    return user;
}

describe("adding a friend", () => {
    it("sends the request for the person picked, and offers nobody already a friend", async () => {
        const user = await openAdd();
        await user.type(screen.getByRole("combobox"), "xy");
        const cy = await screen.findByRole("option", { name: /Cy/ });
        expect(screen.queryByRole("option", { name: /Bob/ })).toBeNull();

        await user.click(cy);
        await waitFor(() => expect(requestFriendAction).toHaveBeenCalledWith("cy", ""));
    });

    it("asks by the exact handle typed on Enter, even with suggestions showing", async () => {
        const user = await openAdd();
        await user.type(screen.getByRole("combobox"), "cy");
        await screen.findByRole("option", { name: /Cy/ });
        await user.keyboard("{Enter}");
        await waitFor(() => expect(requestFriendByUsernameAction).toHaveBeenCalledWith("cy", ""));
        expect(requestFriendAction).not.toHaveBeenCalled();
    });
});
