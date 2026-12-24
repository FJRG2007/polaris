// @vitest-environment jsdom

/**
 * A fence typed into a composer opens and closes a code block, and none of its
 * backticks are left in the code.
 *
 * Typing ```powershell, Enter, the code and then ``` used to leave the closing
 * fence inside the block as code - in Chat and in Tasks, which share the
 * composer. Discord, Slack and GitHub close the block on it, and so does this.
 */

import type { Editor } from "@tiptap/core";
import { MessagesWrapper } from "../setup/i18n";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";

vi.mock("@/app/(app)/mention-actions", () => ({
    resolveReferencesAction: async () => ({}),
    searchMentionsAction: async () => []
}));

const { RichTextEditor } = await import("@/components/rich-text/rich-text-editor");
const md = await import("@/components/rich-text/markdown");

if (!Range.prototype.getClientRects) Range.prototype.getClientRects = () => [] as unknown as DOMRectList;
if (!Range.prototype.getBoundingClientRect) Range.prototype.getBoundingClientRect = () => new DOMRect();
if (!Element.prototype.getClientRects) Element.prototype.getClientRects = () => [] as unknown as DOMRectList;

/** A computer: Enter sends, shift+Enter breaks the line. */
function computer() {
    vi.stubGlobal("matchMedia", (query: string) => ({
        matches: query === "(any-pointer: fine)",
        media: query,
        addEventListener() {},
        removeEventListener() {}
    }));
}

afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
});

async function composer(onSubmit: (markdown: string) => void = () => {}) {
    computer();
    const { container } = render(<RichTextEditor value="" onSubmit={onSubmit} />, {
        wrapper: MessagesWrapper
    });
    const field = await waitFor(() => {
        const found = container.querySelector<HTMLElement>(".ProseMirror");
        if (!found || !(found as unknown as { editor?: Editor }).editor) throw new Error("no editor yet");
        return found;
    });
    const editor = (field as unknown as { editor: Editor }).editor;
    editor.commands.focus();
    return { field, editor };
}

/** Each character the way a keyboard puts it in: offered to the input rules
 *  first, inserted as plain text when nothing takes it. */
function type(editor: Editor, text: string) {
    const view = editor.view;
    for (const char of text) {
        const { from, to } = view.state.selection;
        const deflt = () => view.state.tr.insertText(char, from, to);
        const taken = view.someProp("handleTextInput", (handle) => handle(view, from, to, char, deflt));
        if (!taken) view.dispatch(deflt());
    }
}

/** A dead key: the text arrives as a composition, which no input rule sees,
 *  and is settled once the composition has really ended. */
async function compose(editor: Editor, text: string) {
    const view = editor.view;
    const input = (view as unknown as { input: { composing: boolean; compositionEndedAt: number } }).input;
    input.composing = true;
    view.dispatch(view.state.tr.insertText(text).setMeta("composition", 1));
    view.dom.dispatchEvent(new CompositionEvent("compositionend", { data: text.slice(-1) }));
    setTimeout(() => (input.composing = false), 20);
    await new Promise((resolve) => setTimeout(resolve, 150));
    // jsdom's navigator reads as Safari, where ProseMirror drops a keydown that
    // lands within 500 ms of a composition ending; a person takes longer than
    // that to type the language after the fence.
    input.compositionEndedAt = -2e8;
}

function enter(field: HTMLElement) {
    fireEvent.keyDown(field, { key: "Enter" });
}

function paste(field: HTMLElement, text: string) {
    fireEvent.paste(field, {
        clipboardData: {
            getData: (kind: string) => (kind === "text/plain" ? text : ""),
            files: [],
            types: ["text/plain"]
        }
    });
}

function blocks(editor: Editor) {
    return (editor.getJSON().content ?? []).map((node) => ({
        type: node.type,
        language: (node.attrs?.language as string | null | undefined) ?? null,
        text: (node.content ?? []).map((child) => (child as { text?: string }).text ?? "").join("")
    }));
}

function caretIn(editor: Editor) {
    return editor.state.selection.$head.parent.type.name;
}

describe("a typed fence", () => {
    it("opens on ```powershell and Enter and closes on the fence typed after the code", async () => {
        const onSubmit = vi.fn();
        const { field, editor } = await composer(onSubmit);
        type(editor, "```powershell");
        enter(field);
        expect(onSubmit).not.toHaveBeenCalled();
        expect(caretIn(editor)).toBe("codeBlock");
        type(editor, "Get-Process");
        enter(field);
        type(editor, "```");
        expect(blocks(editor)).toEqual([
            { type: "codeBlock", language: "powershell", text: "Get-Process" },
            { type: "paragraph", language: null, text: "" }
        ]);
        expect(caretIn(editor)).toBe("paragraph");
        enter(field);
        await waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(1));
        expect(onSubmit.mock.calls[0]![0]).toBe("```powershell\nGet-Process\n```");
    });

    it("closes on a fence typed at the end of a code line", async () => {
        const { field, editor } = await composer();
        type(editor, "```powershell");
        enter(field);
        type(editor, "Get-Process```");
        expect(blocks(editor)).toEqual([
            { type: "codeBlock", language: "powershell", text: "Get-Process" },
            { type: "paragraph", language: null, text: "" }
        ]);
        expect(caretIn(editor)).toBe("paragraph");
    });

    it("only closes on the third backtick, and keeps backticks that are code", async () => {
        const { field, editor } = await composer();
        type(editor, "``` ");
        expect(caretIn(editor)).toBe("codeBlock");
        type(editor, "echo `date` ``x");
        enter(field);
        type(editor, "``");
        expect(blocks(editor)[0]).toEqual({ type: "codeBlock", language: null, text: "echo `date` ``x\n``" });
        expect(caretIn(editor)).toBe("codeBlock");
        type(editor, "`");
        expect(blocks(editor)[0]).toEqual({ type: "codeBlock", language: null, text: "echo `date` ``x" });
        expect(caretIn(editor)).toBe("paragraph");
    });

    it("leaves a fence typed in the middle of the code as code", async () => {
        const { field, editor } = await composer();
        type(editor, "```");
        enter(field);
        type(editor, "a");
        enter(field);
        type(editor, "b");
        editor.commands.setTextSelection(editor.state.selection.from - 2);
        type(editor, "```");
        expect(blocks(editor)[0]!.text).toBe("a```\nb");
        expect(caretIn(editor)).toBe("codeBlock");
    });

    it("gives an empty block in the language for ```powershell``` on one line", async () => {
        const { editor } = await composer();
        type(editor, "```powershell```");
        expect(blocks(editor)).toEqual([
            { type: "codeBlock", language: "powershell", text: "" },
            { type: "paragraph", language: null, text: "" }
        ]);
        expect(caretIn(editor)).toBe("codeBlock");
        type(editor, "dir");
        expect(md.docToMarkdown(editor.getJSON())).toBe("```powershell\ndir\n```");
    });

    it("gives a block holding the code for ```ls -la``` on one line", async () => {
        const { editor } = await composer();
        type(editor, "```ls -la```");
        expect(blocks(editor)).toEqual([
            { type: "codeBlock", language: null, text: "ls -la" },
            { type: "paragraph", language: null, text: "" }
        ]);
        expect(caretIn(editor)).toBe("paragraph");
    });
});

describe("a fence from a dead key", () => {
    it("closes the block when the closing backticks arrive as a composition", async () => {
        const { field, editor } = await composer();
        await compose(editor, "```");
        type(editor, "powershell");
        enter(field);
        expect(caretIn(editor)).toBe("codeBlock");
        type(editor, "Get-Process");
        enter(field);
        await compose(editor, "``");
        await compose(editor, "`");
        expect(blocks(editor)).toEqual([
            { type: "codeBlock", language: "powershell", text: "Get-Process" },
            { type: "paragraph", language: null, text: "" }
        ]);
        expect(caretIn(editor)).toBe("paragraph");
    });

    it("turns ```powershell``` into a block when the last backtick is composed", async () => {
        const { editor } = await composer();
        await compose(editor, "```");
        type(editor, "powershell");
        await compose(editor, "```");
        expect(blocks(editor)).toEqual([
            { type: "codeBlock", language: "powershell", text: "" },
            { type: "paragraph", language: null, text: "" }
        ]);
    });
});

describe("a pasted fence", () => {
    it("becomes a block with only the code when pasted into a line", async () => {
        const { field, editor } = await composer();
        paste(field, "```powershell\nGet-Process\nGet-Service\n```");
        expect(blocks(editor)[0]).toEqual({
            type: "codeBlock",
            language: "powershell",
            text: "Get-Process\nGet-Service"
        });
        expect(md.docToMarkdown(editor.getJSON())).toContain("```powershell\nGet-Process\nGet-Service\n```");
    });

    it("loses its fences when pasted into an open block, and gives it the language", async () => {
        const { field, editor } = await composer();
        type(editor, "```");
        enter(field);
        expect(caretIn(editor)).toBe("codeBlock");
        paste(field, "```powershell\r\nGet-Process\r\n```\r\n");
        expect(blocks(editor)).toEqual([
            { type: "codeBlock", language: "powershell", text: "Get-Process" },
            { type: "paragraph", language: null, text: "" }
        ]);
    });

    it("keeps a fence that is only part of the code pasted into a block", async () => {
        const { field, editor } = await composer();
        type(editor, "```");
        enter(field);
        paste(field, "echo one\n```\necho two");
        expect(blocks(editor)).toEqual([
            { type: "codeBlock", language: null, text: "echo one\n```\necho two" },
            { type: "paragraph", language: null, text: "" }
        ]);
    });
});

describe("the Markdown of a block", () => {
    it("round-trips as a powershell fence", () => {
        const doc = md.markdownToDoc("```powershell\nGet-Process | Sort-Object CPU\n```");
        expect(doc.content?.[0]).toMatchObject({ type: "codeBlock", attrs: { language: "powershell" } });
        expect(md.docToMarkdown(doc)).toBe("```powershell\nGet-Process | Sort-Object CPU\n```");
    });
});
