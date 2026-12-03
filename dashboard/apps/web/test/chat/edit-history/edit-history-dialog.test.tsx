// @vitest-environment jsdom
/**
 * The edit history dialog over a long history.
 *
 * It asks for the newest page when it opens and the next one only when the end
 * of the list scrolls into view; a sealed page is opened on this device when it
 * arrives, never the whole history up front; a page that fails says so in the
 * list with a way to ask again; and closing it cancels what is still on its way.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ChatEditHistory, ChatMessageView, ChatMessageVersion } from "@/lib/chat/messages";

const editHistory = vi.fn<(messageId: string, proof?: string | null, signal?: AbortSignal, cursor?: string | null) => Promise<{ history?: ChatEditHistory; error?: string }>>();
const openSealedVersions = vi.fn(async (_channel: string, _message: string, versions: readonly { ciphertext: string }[]) =>
    versions.map((version) => ({ body: `opened ${version.ciphertext}` }))
);

vi.mock("@/app/(app)/chat/chat-reads", () => ({ editHistory }));
vi.mock("@/app/(app)/chat/lock-session", () => ({ unlockProofFor: () => null }));
vi.mock("@/lib/chat/e2ee/sealed-chat", () => ({ openSealedVersions }));
vi.mock("@/components/rich-text/rich-text", () => ({
    RichText: ({ value }: { value: string }) => <span>{value}</span>
}));
vi.mock("@/components/relative-time", () => ({ RelativeTime: ({ iso }: { iso: string }) => <time>{iso}</time> }));
const translate = Object.assign((key: string) => key, { rich: (key: string) => key });
vi.mock("@/components/i18n/i18n-provider", () => ({ useTranslations: () => translate }));

const { EditHistoryDialog } = await import("@/app/(app)/chat/edit-history-dialog");

const message = { id: "message-1", channelId: "channel-1", body: "the words now" } as unknown as ChatMessageView;

/** Version `n` of a plain history, or a sealed one whose ciphertext names it. */
function version(n: number, sealed = false): ChatMessageVersion {
    return {
        id: `edit-${n}`,
        body: sealed ? "" : `version ${n}`,
        replacedAt: new Date(Date.UTC(2026, 7, 15, 12, 0, 0, 1000 - n)).toISOString(),
        ...(sealed
            ? {
                  sealed: {
                      clientKey: "key",
                      device: "device",
                      epoch: "1",
                      senderLeaf: 0,
                      revision: n,
                      ciphertext: `c${n}`,
                      signature: "s",
                      signatureKey: "k"
                  }
              }
            : {})
    };
}

/** Page `index` of thirty, with a cursor after it when `more`. */
function page(index: number, more: boolean, sealed = false): { history: ChatEditHistory } {
    const versions = Array.from({ length: 30 }, (_, n) => version(index * 30 + n, sealed));
    return { history: { kept: true, versions, ...(more ? { nextCursor: `cursor-${index + 1}` } : {}) } };
}

const ROW = 80;
const VIEW = 320;
let scrollTop = 0;

beforeEach(() => {
    scrollTop = 0;
    editHistory.mockReset();
    openSealedVersions.mockClear();
    // jsdom lays nothing out: the scroller is a 320px window and every row 80px.
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
        const height = this.dataset.testid === "edit-history-scroller" ? VIEW : this.dataset.index !== undefined ? ROW : 0;
        return { x: 0, y: 0, top: 0, left: 0, right: 400, bottom: height, width: 400, height, toJSON: () => ({}) } as DOMRect;
    });
});

afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
});

/** Scroll the list to its end, the way a reader reaching the bottom would. */
async function scrollToEnd(): Promise<void> {
    const scroller = screen.getByTestId("edit-history-scroller");
    Object.defineProperty(scroller, "scrollTop", {
        configurable: true,
        get: () => scrollTop,
        set: (value: number) => {
            scrollTop = value;
        }
    });
    scrollTop = scroller.scrollHeight || 100_000;
    await act(async () => {
        fireEvent.scroll(scroller);
    });
}

describe("edit history dialog", () => {
    it("asks for the newest page only, and the next when the end comes into view", async () => {
        editHistory.mockResolvedValueOnce(page(0, true)).mockResolvedValueOnce(page(1, false));
        render(<EditHistoryDialog message={message} onOpenChange={() => undefined} />);

        expect(await screen.findByText("version 0")).toBeTruthy();
        expect(screen.getByText("the words now")).toBeTruthy();
        expect(editHistory).toHaveBeenCalledTimes(1);
        expect(editHistory.mock.calls[0]?.[3]).toBeNull();
        // Only the rows in view are drawn, not all thirty.
        expect(screen.queryByText("version 29")).toBeNull();

        await scrollToEnd();
        await waitFor(() => expect(editHistory).toHaveBeenCalledTimes(2));
        expect(editHistory.mock.calls[1]?.[3]).toBe("cursor-1");
        await waitFor(() => expect(screen.getByText("version 59")).toBeTruthy());

        // The last page had no cursor: reaching the end again asks nothing more.
        await scrollToEnd();
        expect(editHistory).toHaveBeenCalledTimes(2);
    });

    it("shows a skeleton row while the next page is on its way", async () => {
        let answer: (value: { history: ChatEditHistory }) => void = () => undefined;
        editHistory
            .mockResolvedValueOnce(page(0, true))
            .mockReturnValueOnce(new Promise((resolve) => (answer = resolve)));
        render(<EditHistoryDialog message={message} onOpenChange={() => undefined} />);
        await screen.findByText("version 0");

        await scrollToEnd();
        await waitFor(() => expect(screen.getByTestId("edit-history-loading")).toBeTruthy());

        await act(async () => answer(page(1, false)));
        await waitFor(() => expect(screen.queryByTestId("edit-history-loading")).toBeNull());
    });

    it("says a later page failed inside the list, and asks again from its button", async () => {
        editHistory
            .mockResolvedValueOnce(page(0, true))
            .mockResolvedValueOnce({ error: "That message is gone" })
            .mockResolvedValueOnce(page(1, false));
        render(<EditHistoryDialog message={message} onOpenChange={() => undefined} />);
        await screen.findByText("version 0");

        await scrollToEnd();
        expect(await screen.findByText("That message is gone")).toBeTruthy();
        // The versions already read stay; the failure does not ask again by itself.
        expect(screen.getByText("version 29")).toBeTruthy();
        expect(editHistory).toHaveBeenCalledTimes(2);

        fireEvent.click(screen.getByRole("button", { name: "editHistory.tryAgain" }));
        await waitFor(() => expect(editHistory).toHaveBeenCalledTimes(3));
        expect(editHistory.mock.calls[2]?.[3]).toBe("cursor-1");
        await waitFor(() => expect(screen.queryByText("That message is gone")).toBeNull());
    });

    it("opens a sealed history a page at a time, as each page arrives", async () => {
        editHistory.mockResolvedValueOnce(page(0, true, true)).mockResolvedValueOnce(page(1, false, true));
        render(<EditHistoryDialog message={message} onOpenChange={() => undefined} />);

        expect(await screen.findByText("opened c0")).toBeTruthy();
        expect(openSealedVersions).toHaveBeenCalledTimes(1);
        expect(openSealedVersions.mock.calls[0]?.[2]).toHaveLength(30);

        await scrollToEnd();
        await waitFor(() => expect(openSealedVersions).toHaveBeenCalledTimes(2));
        expect(openSealedVersions.mock.calls[1]?.[2]?.[0]).toMatchObject({ ciphertext: "c30" });
    });

    it("cancels a page still on its way when it closes", async () => {
        editHistory.mockReturnValueOnce(new Promise(() => undefined));
        const { rerender } = render(<EditHistoryDialog message={message} onOpenChange={() => undefined} />);
        await waitFor(() => expect(editHistory).toHaveBeenCalledTimes(1));
        const signal = editHistory.mock.calls[0]?.[2];
        expect(signal?.aborted).toBe(false);

        rerender(<EditHistoryDialog message={null} onOpenChange={() => undefined} />);
        expect(signal?.aborted).toBe(true);
    });

    it("keeps the empty and not-kept answers", async () => {
        editHistory.mockResolvedValueOnce({ history: { kept: false, versions: [] } });
        render(<EditHistoryDialog message={message} onOpenChange={() => undefined} />);
        expect(await screen.findByText("editHistory.earlierVersionsAreNotKept")).toBeTruthy();
        cleanup();

        editHistory.mockResolvedValueOnce({ history: { kept: true, versions: [] } });
        render(<EditHistoryDialog message={message} onOpenChange={() => undefined} />);
        expect(await screen.findByText("editHistory.nothingEarlierWasRecordedFor")).toBeTruthy();
    });
});
