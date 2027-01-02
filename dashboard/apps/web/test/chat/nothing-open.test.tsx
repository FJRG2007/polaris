// @vitest-environment jsdom

/** "Pick a conversation" under a conversation's address asks for the conversation (BUG-0574). */

import { MessagesWrapper } from "../setup/i18n";
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

let pathname = "/chat";
const router = { replace: vi.fn(), refresh: vi.fn() };
vi.mock("next/navigation", () => ({ usePathname: () => pathname, useRouter: () => router }));
vi.mock("@/app/(app)/chat/chat-shell", () => ({
    conversationOnScreen: (path: string) => path.startsWith("/chat/c/")
}));

const { NothingOpen } = await import("@/app/(app)/chat/nothing-open");

beforeEach(() => void vi.useFakeTimers());
afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.clearAllMocks();
    window.history.replaceState(null, "", "/");
});

const draw = () => render(<NothingOpen>Pick a conversation.</NothingOpen>, { wrapper: MessagesWrapper });

describe("chat with nothing open", () => {
    it("says so, and asks for nothing", () => {
        pathname = "/chat";
        draw();
        act(() => void vi.advanceTimersByTime(10_000));
        expect(screen.getByText("Pick a conversation.")).toBeTruthy();
        expect(router.replace).not.toHaveBeenCalled();
    });

    it("left under a conversation's address, draws it on its way and asks for it again", () => {
        pathname = "/chat/c/abc";
        window.history.replaceState(null, "", "/chat/c/abc?answer=1");
        draw();
        expect(screen.queryByText("Pick a conversation.")).toBeNull();
        act(() => void vi.advanceTimersByTime(300));
        expect(router.replace).toHaveBeenCalledWith("/chat/c/abc?answer=1", { scroll: false });
    });

    it("asks for nothing when the conversation arrives by itself", () => {
        pathname = "/chat/c/abc";
        draw().unmount();
        act(() => void vi.advanceTimersByTime(10_000));
        expect(router.replace).not.toHaveBeenCalled();
        expect(router.refresh).not.toHaveBeenCalled();
    });
});
