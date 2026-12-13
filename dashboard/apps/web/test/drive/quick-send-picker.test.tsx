// @vitest-environment jsdom

/**
 * Quick send picks its recipients with the one people picker: somebody who
 * takes no transfers is listed grayed with the reason, and the people picked
 * are shown as chips that can be taken off again.
 */

import { MessagesWrapper } from "../setup/i18n";
import userEvent from "@testing-library/user-event";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const findTransferPeopleAction = vi.fn();

vi.mock("next/navigation", () => ({
    useRouter: () => ({ push: () => undefined, refresh: () => undefined })
}));
vi.mock("@/lib/session", () => ({}));
vi.mock("@/lib/auth", () => ({}));
vi.mock("@/app/(app)/drive/transfer-actions", () => ({
    findTransferPeopleAction: (term: string) => findTransferPeopleAction(term)
}));
vi.mock("@/app/(app)/drive/quick-send/actions", () => ({
    createQuickSendAction: async () => ({ ok: false, error: "unused" }),
    finishQuickSendAction: async () => ({ ok: false, error: "unused" }),
    listQuickSendsAction: async () => [],
    revokeQuickSendAction: async () => ({ ok: true })
}));
vi.mock("@/components/avatar", () => ({ Avatar: () => null }));

const { QuickSendView } = await import("@/app/(app)/drive/quick-send/quick-send-view");

afterEach(cleanup);
beforeEach(() => {
    vi.clearAllMocks();
    findTransferPeopleAction.mockResolvedValue({
        results: [
            { id: "bob", name: "Bob", allowed: true },
            { id: "eve", name: "Eve", allowed: false }
        ],
        withheld: 0
    });
});

describe("quick send recipients", () => {
    it("grays somebody who takes no transfers and adds a pick as a chip", async () => {
        const user = userEvent.setup();
        render(<QuickSendView initial={[]} canSend maxBytes={1024} />, {
            wrapper: MessagesWrapper
        });

        const box = screen.getByRole("combobox", { name: "Send to people (optional)" });
        await user.type(box, "xx");
        const eve = await screen.findByRole("option", { name: /Eve/ });
        expect(eve.getAttribute("aria-disabled")).toBe("true");

        await user.click(screen.getByRole("option", { name: /Bob/ }));
        expect(screen.getByRole("button", { name: /Bob/ })).toBeTruthy();
        expect(screen.queryByRole("option", { name: /Bob/ })).toBeNull();
    });
});
