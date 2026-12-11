// @vitest-environment jsdom

/**
 * What the rail does before the router answers.
 *
 * Pinned: a conversation read ahead lands in the page's memory, at most once
 * per window and never twice at a time, and never one behind the chat lock;
 * the pressed row is marked at once and lets go when the address catches up;
 * a modified press (a new tab) marks nothing.
 */

import * as chatCache from "@/lib/chat/offline/chat-cache";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";

const readNewestPage = vi.fn(async (channelId: string) => ({
    page: { messages: [{ id: `m-${channelId}`, channelId, sealed: false }], olderThan: null }
}));

vi.mock("@/app/(app)/chat/message-reads", () => ({ readNewestPage }));
vi.mock("@/app/(app)/chat/lock-session", () => ({ unlockProofFor: () => null }));
vi.mock("@/lib/chat/e2ee/sealed-chat", () => ({
    sealedChatActive: () => false,
    onSealedChatActive: () => () => undefined,
    openSealed: async () => new Map(),
    openedContent: () => undefined
}));
vi.mock("@/app/(app)/chat/opened-sealed", () => ({ unopened: () => new Map() }));

const { OpeningContext, WARM_AFTER_MS, WARM_FRESH_MS, forgetWarmed, useOpening, useRowIntent, warmConversation } =
    await import("@/app/(app)/chat/rail-intent");

beforeEach(() => {
    vi.clearAllMocks();
    forgetWarmed();
});

afterEach(() => {
    cleanup();
    vi.useRealTimers();
    for (const id of ["c1", "c2"]) chatCache.forgetCachedMessages(id);
});

describe("reading a conversation ahead", () => {
    it("puts its newest page in the page's memory", async () => {
        await warmConversation("c1", { now: 1_000 });
        expect(chatCache.cachedMessagesNow("c1")?.map((entry) => entry.id)).toEqual(["m-c1"]);
    });

    it("asks once per window, and once at a time", async () => {
        await Promise.all([warmConversation("c1", { now: 1_000 }), warmConversation("c1", { now: 1_000 })]);
        await warmConversation("c1", { now: 1_000 + WARM_FRESH_MS - 1 });
        expect(readNewestPage).toHaveBeenCalledTimes(1);
        await warmConversation("c1", { now: 1_000 + WARM_FRESH_MS });
        expect(readNewestPage).toHaveBeenCalledTimes(2);
    });

    it("never reads one behind the chat lock", async () => {
        await warmConversation("c1", { locked: true });
        expect(readNewestPage).not.toHaveBeenCalled();
        expect(chatCache.cachedMessagesNow("c1")).toBeNull();
    });

    it("keeps nothing from an answer that says the conversation is locked", async () => {
        readNewestPage.mockResolvedValueOnce({
            page: { messages: [{ id: "m-c2", channelId: "c2", sealed: false }], olderThan: null },
            channel: { locked: true }
        } as never);
        await warmConversation("c2");
        expect(chatCache.cachedMessagesNow("c2")).toBeNull();
    });
});

function RailRow({ id }: { id: string }) {
    const intent = useRowIntent(id, false);
    return (
        <a
            href={`#${id}`}
            data-marked={intent.opening === id ? "yes" : "no"}
            onClick={(event) => {
                event.preventDefault();
                intent.onClick(event);
            }}
            onPointerEnter={intent.onPointerEnter}
            onPointerLeave={intent.onPointerLeave}
        >
            {id}
        </a>
    );
}

function Rail({ open }: { open: string | null }) {
    const opening = useOpening(open);
    return (
        <OpeningContext.Provider value={opening}>
            <p data-testid="shown">{opening.shown ?? "none"}</p>
            <RailRow id="c1" />
            <RailRow id="c2" />
        </OpeningContext.Provider>
    );
}

describe("the pressed row", () => {
    it("is marked as open at once, until the address catches up", () => {
        const view = render(<Rail open="c1" />);
        expect(screen.getByTestId("shown").textContent).toBe("c1");
        fireEvent.click(screen.getByRole("link", { name: "c2" }), { button: 0 });
        expect(screen.getByTestId("shown").textContent).toBe("c2");
        view.rerender(<Rail open="c2" />);
        expect(screen.getByTestId("shown").textContent).toBe("c2");
    });

    it("marks nothing for a press that opens a new tab", () => {
        render(<Rail open="c1" />);
        fireEvent.click(screen.getByRole("link", { name: "c2" }), { button: 0, ctrlKey: true });
        expect(screen.getByTestId("shown").textContent).toBe("c1");
    });

    it("is read ahead once the pointer rests on it, and not when it passes over", async () => {
        vi.useFakeTimers();
        render(<Rail open="c1" />);
        fireEvent.pointerEnter(screen.getByRole("link", { name: "c1" }));
        fireEvent.pointerLeave(screen.getByRole("link", { name: "c1" }));
        fireEvent.pointerEnter(screen.getByRole("link", { name: "c2" }));
        await act(async () => {
            vi.advanceTimersByTime(WARM_AFTER_MS);
        });
        expect(readNewestPage).toHaveBeenCalledTimes(1);
        expect(readNewestPage).toHaveBeenCalledWith("c2", null);
    });
});
