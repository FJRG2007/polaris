// @vitest-environment jsdom

/**
 * Settings > Blocked as somebody with a long list uses it.
 *
 * The first page comes with the screen and says how many there are in all; a
 * search goes to the server (never filtered out of what happens to be loaded);
 * several can be selected and unblocked at once after Polaris' own dialog, and
 * they leave the list at once and come back if the server refuses; an address
 * or a domain can be typed in, and anything else is said to be wrong before it
 * is sent.
 */

import { ToastProvider } from "@polaris/ui";
import { MessagesWrapper } from "../../setup/i18n";
import type { BlockedPage, BlockedSender } from "@/lib/mailbox/blocking";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";

vi.mock("next/navigation", () => ({
    useRouter: () => ({ refresh: () => undefined, push: () => undefined }),
    useSearchParams: () => new URLSearchParams()
}));
vi.mock("@/lib/session", () => ({}));
vi.mock("@/lib/auth", () => ({}));
vi.mock("@/app/(app)/mail/sender-face", () => ({ SenderFace: () => <span data-face /> }));

const listBlockedAction = vi.fn(async (..._args: unknown[]): Promise<Record<string, unknown>> => ({
    page: { items: [], total: 0, next: null }
}));
const unblockSendersAction = vi.fn(
    async (..._args: unknown[]): Promise<Record<string, unknown>> => ({ removed: 2 })
);
const blockSenderAction = vi.fn(
    async (..._args: unknown[]): Promise<Record<string, unknown>> => ({})
);
vi.mock("@/app/(app)/mail/actions", () => ({
    listBlockedAction: (...args: unknown[]) => listBlockedAction(...args),
    unblockSendersAction: (...args: unknown[]) => unblockSendersAction(...args),
    blockSenderAction: (...args: unknown[]) => blockSenderAction(...args),
    importBlockedAction: async () => ({ added: 0, invalid: 0 })
}));

const { BlockedView } = await import("@/app/(app)/mail/settings/blocked/blocked-view");

const ACCOUNT = {
    id: "00000000-0000-4000-8000-00000000acc1",
    address: "me@example.com",
    displayName: "",
    label: "",
    color: null,
    service: "custom",
    serviceName: "Custom",
    auth: "password"
};

function sender(index: number, extra: Partial<BlockedSender> = {}): BlockedSender {
    return {
        id: `00000000-0000-4000-8000-${String(index).padStart(12, "0")}`,
        value: `sender${index}@example.com`,
        kind: "address",
        name: "",
        as: "trash",
        caught: 0,
        createdAt: "2026-12-01T00:00:00.000Z",
        ...extra
    };
}

const FIRST: BlockedPage = {
    items: [
        sender(1, { name: "Ada Lovelace" }),
        sender(2),
        sender(3, { value: "spam.example", kind: "domain" })
    ],
    total: 1_000_000,
    next: "00000000-0000-4000-8000-000000000003"
};

function screenWith(page: BlockedPage = FIRST) {
    listBlockedAction.mockImplementation(async () => ({ page }));
    render(
        <ToastProvider>
            <MessagesWrapper>
                <BlockedView accounts={[ACCOUNT] as never} firstPages={{ [ACCOUNT.id]: page }} />
            </MessagesWrapper>
        </ToastProvider>
    );
}

beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers({ shouldAdvanceTime: true });
});
afterEach(() => {
    cleanup();
    vi.useRealTimers();
});

describe("the Blocked screen", () => {
    it("shows the first page at once with the total, a domain as everyone at it", async () => {
        screenWith();
        expect(screen.getByText("1,000,000 blocked")).toBeTruthy();
        expect(screen.getByText("Ada Lovelace", { exact: false })).toBeTruthy();
        expect(screen.getByText("Anyone at spam.example")).toBeTruthy();
        expect(await screen.findByRole("button", { name: "Show more" })).toBeTruthy();
    });

    it("asks the server to search, once typing stops", async () => {
        screenWith();
        listBlockedAction.mockClear();
        fireEvent.change(screen.getByRole("searchbox", { name: "Search blocked senders" }), {
            target: { value: "acme" }
        });
        expect(listBlockedAction).not.toHaveBeenCalled();
        await act(async () => {
            await vi.advanceTimersByTimeAsync(300);
        });
        expect(listBlockedAction).toHaveBeenCalledWith(ACCOUNT.id, { query: "acme", after: null });
    });

    it("asks for the next page after the last row shown", async () => {
        screenWith();
        await act(async () => {
            await vi.advanceTimersByTimeAsync(300);
        });
        listBlockedAction.mockClear();
        const more = await screen.findByRole("button", { name: "Show more" });
        await act(async () => {
            fireEvent.click(more);
        });
        expect(listBlockedAction).toHaveBeenCalledWith(ACCOUNT.id, {
            query: "",
            after: FIRST.next
        });
    });

    it("unblocks several at once after asking, and puts them back if refused", async () => {
        screenWith();
        await act(async () => {
            await vi.advanceTimersByTimeAsync(300);
        });
        fireEvent.click(screen.getByRole("checkbox", { name: "Select sender1@example.com" }));
        fireEvent.click(screen.getByRole("checkbox", { name: "Select sender2@example.com" }));
        fireEvent.click(screen.getByRole("button", { name: "Unblock 2" }));

        const dialog = await screen.findByRole("dialog");
        expect(within(dialog).getByText("Unblock 2 senders?")).toBeTruthy();
        unblockSendersAction.mockResolvedValueOnce({ error: "That block could not be removed." });
        await act(async () => {
            fireEvent.click(within(dialog).getByRole("button", { name: "Unblock" }));
        });
        expect(unblockSendersAction).toHaveBeenCalledWith(ACCOUNT.id, [
            FIRST.items[0]!.id,
            FIRST.items[1]!.id
        ]);
        // Refused: both rows are back.
        expect(screen.getByText("sender2@example.com")).toBeTruthy();
        expect(screen.getByText("1,000,000 blocked")).toBeTruthy();
    });

    it("blocks a typed domain from the header's dialog, and says what is wrong with anything else", async () => {
        screenWith({ items: [], total: 0, next: null });
        expect(screen.queryByRole("textbox", { name: /Address or domain/ })).toBeNull();
        fireEvent.click(screen.getByRole("button", { name: "Block an address or domain" }));
        const field = screen.getByRole("textbox", { name: /Address or domain/ });
        const add = screen.getByRole("button", { name: "Block" });

        fireEvent.change(field, { target: { value: "not a sender" } });
        expect(
            screen.getByText("Enter an email address or a domain like example.com.")
        ).toBeTruthy();
        expect(add.getAttribute("aria-disabled")).toBe("true");

        blockSenderAction.mockResolvedValueOnce({
            blocked: sender(9, { value: "spam.example", kind: "domain" })
        });
        fireEvent.change(field, { target: { value: "@Spam.Example" } });
        await act(async () => {
            fireEvent.click(add);
        });
        expect(blockSenderAction).toHaveBeenCalledWith(ACCOUNT.id, {
            value: "spam.example",
            as: "trash"
        });
        expect(screen.getByText("Anyone at spam.example")).toBeTruthy();
        expect(screen.queryByRole("textbox", { name: /Address or domain/ })).toBeNull();
    });
});
