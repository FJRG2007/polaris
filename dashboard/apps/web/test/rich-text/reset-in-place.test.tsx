// @vitest-environment jsdom

/**
 * Starting the box over keeps the caret in it (BUG-0164).
 *
 * The chat composer cleared itself, and put a message in for editing, by
 * rebuilding the editor under a new key. Whatever was typed while the new one
 * mounted went nowhere: pressing Edit and typing straight away lost the words.
 * `resetAt` replaces the document on the same editor instead.
 */

import { MessagesWrapper } from "../setup/i18n";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";

vi.mock("@/app/(app)/mention-actions", () => ({
    resolveReferencesAction: async () => ({}),
    searchMentionsAction: async () => []
}));

const { RichTextEditor } = await import("@/components/rich-text/rich-text-editor");

if (!Range.prototype.getClientRects) Range.prototype.getClientRects = () => [] as unknown as DOMRectList;
if (!Range.prototype.getBoundingClientRect) Range.prototype.getBoundingClientRect = () => new DOMRect();
if (!Element.prototype.getClientRects) Element.prototype.getClientRects = () => [] as unknown as DOMRectList;

afterEach(() => cleanup());

describe("resetting the editor", () => {
    it("replaces the words on the same, still focused editor", async () => {
        const onSubmit = vi.fn();
        const box = (value: string, resetAt: number) => (
            <RichTextEditor value={value} resetAt={resetAt} onSubmit={onSubmit} />
        );
        const { container, rerender } = render(box("a draft", 0), { wrapper: MessagesWrapper });
        const field = await waitFor(() => {
            const found = container.querySelector<HTMLElement>(".ProseMirror");
            if (!found?.textContent?.includes("a draft")) throw new Error("no editor yet");
            return found;
        });
        field.focus();
        expect(document.activeElement).toBe(field);

        // Edit pressed with the caret in the box: the message's words go in.
        rerender(box("the message being corrected", 1));
        await waitFor(() => expect(field.textContent).toBe("the message being corrected"));
        expect(container.querySelector(".ProseMirror")).toBe(field);
        expect(document.activeElement).toBe(field);

        // What Enter sends is the new document, not the one it replaced.
        fireEvent.keyDown(field, { key: "Enter" });
        expect(onSubmit).toHaveBeenLastCalledWith("the message being corrected");

        // And the same for emptying it after sending.
        rerender(box("", 2));
        await waitFor(() => expect(field.textContent).toBe(""));
        expect(document.activeElement).toBe(field);
    });

    it("leaves the document alone when the value changes without a reset", async () => {
        const { container, rerender } = render(<RichTextEditor value="typed so far" resetAt={0} />, {
            wrapper: MessagesWrapper
        });
        const field = await waitFor(() => {
            const found = container.querySelector<HTMLElement>(".ProseMirror");
            if (!found?.textContent?.includes("typed so far")) throw new Error("no editor yet");
            return found;
        });
        field.focus();
        rerender(<RichTextEditor value="something else" resetAt={0} />);
        await new Promise((resolve) => setTimeout(resolve, 20));
        expect(field.textContent).toBe("typed so far");
    });
});
