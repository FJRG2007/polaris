// @vitest-environment jsdom

/**
 * A file dropped anywhere over a conversation reaches the real composer in it:
 * staged when it fits, refused with a notice that can be dismissed when it is
 * over the limit - with a link to raise it for an administrator - and not taken
 * at all while the composer is disabled.
 */

import { useState } from "react";
import { MessagesWrapper } from "../setup/i18n";
import { DEFAULT_CHAT_RULES } from "@polaris/core";
import { Composer } from "@/app/(app)/chat/composer";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { FileDropOverlay, FileDropSinkProvider, useFileDropArea } from "@/components/file-drop";

vi.mock("@/app/(app)/mention-actions", () => ({
    searchMentionsAction: async () => ({ results: [] }),
    resolveReferencesAction: async () => ({ labels: {} })
}));
vi.mock("@/app/(app)/chat/actions", () => ({
    typingAction: async () => undefined
}));

afterEach(cleanup);

if (!document.elementFromPoint) document.elementFromPoint = () => null;
if (!Range.prototype.getClientRects)
    Range.prototype.getClientRects = () => [] as unknown as DOMRectList;
if (!Range.prototype.getBoundingClientRect)
    Range.prototype.getBoundingClientRect = () =>
        ({ top: 0, left: 0, right: 0, bottom: 0, width: 0, height: 0, x: 0, y: 0 }) as DOMRect;

const RULES = { ...DEFAULT_CHAT_RULES, maxAttachmentMib: 1 };
const SETTINGS_HREF = "/admin/apps/chat/settings";

let conversations = 0;

function Conversation({
    disabled = false,
    raiseLimitHref = null
}: {
    disabled?: boolean;
    raiseLimitHref?: string | null;
}) {
    const area = useFileDropArea();
    const [channelId] = useState(() => `drop-${(conversations += 1)}`);
    return (
        <FileDropSinkProvider value={area.register}>
            <section data-testid="conversation" {...area.dropProps} className="relative">
                <ul data-testid="messages" />
                <Composer
                    channelId={channelId}
                    rules={RULES}
                    disabled={disabled}
                    raiseLimitHref={raiseLimitHref}
                    placeholder="Message"
                    onSend={async () => undefined}
                />
                <FileDropOverlay over={area.over} label="Drop to attach" />
            </section>
        </FileDropSinkProvider>
    );
}

const withFiles = (files: File[]) => ({
    dataTransfer: { types: ["Files"], files, dropEffect: "none" }
});

async function mounted(container: HTMLElement) {
    await waitFor(() => {
        if (!container.querySelector(".ProseMirror")) throw new Error("the editor did not mount");
    });
}

describe("dropping files over a conversation with a real composer", () => {
    it("stages a file dropped on the messages, with one overlay", async () => {
        const { container } = render(<Conversation />, { wrapper: MessagesWrapper });
        await mounted(container);
        const file = new File(["a,b,c"], "numbers.csv", { type: "text/csv" });
        fireEvent.dragEnter(screen.getByTestId("messages"), withFiles([file]));
        expect(screen.getAllByText("Drop to attach")).toHaveLength(1);
        fireEvent.drop(screen.getByTestId("messages"), withFiles([file]));
        expect(await screen.findByText("numbers.csv")).toBeTruthy();
    });

    it("refuses a file over the limit with a dismissable notice and a link for an administrator", async () => {
        const { container } = render(<Conversation raiseLimitHref={SETTINGS_HREF} />, {
            wrapper: MessagesWrapper
        });
        await mounted(container);
        const big = new File([new Uint8Array(1024 * 1024 + 1)], "big.csv", { type: "text/csv" });
        fireEvent.drop(screen.getByTestId("messages"), withFiles([big]));

        const alert = await screen.findByRole("alert");
        expect(alert.textContent).toContain("big.csv");
        expect(screen.getByRole("link", { name: "Raise the limit" }).getAttribute("href")).toBe(
            SETTINGS_HREF
        );

        fireEvent.click(screen.getByRole("button", { name: "Dismiss" }));
        await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
    });

    it("takes nothing while the composer is disabled", async () => {
        const { container } = render(<Conversation disabled />, { wrapper: MessagesWrapper });
        await mounted(container);
        const file = new File(["a,b,c"], "numbers.csv", { type: "text/csv" });
        fireEvent.dragEnter(screen.getByTestId("messages"), withFiles([file]));
        expect(screen.queryByText("Drop to attach")).toBeNull();
        fireEvent.drop(screen.getByTestId("messages"), withFiles([file]));
        expect(screen.queryByText("numbers.csv")).toBeNull();
    });
});
