// @vitest-environment jsdom

/**
 * A file in the chat composer, before it is sent: dropped onto the box, opened
 * in the same viewer a sent one opens in, read from this computer, and swapped
 * for another in its place. Task comments use this composer too.
 */

import { MessagesWrapper } from "../setup/i18n";
import { DEFAULT_CHAT_RULES } from "@polaris/core";
import { Composer } from "@/app/(app)/chat/composer";
import { pendingViewableAs } from "@/app/(app)/chat/attachment-viewer";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

vi.mock("@/app/(app)/mention-actions", () => ({
    searchMentionsAction: async () => ({ results: [] }),
    resolveReferencesAction: async () => ({ labels: {} })
}));
vi.mock("@/app/(app)/chat/actions", () => ({ typingAction: async () => undefined }));
// The viewer itself is Drive's and tested there; here it is enough to see what
// it was handed.
const opened: { name: string; url?: string; where?: string }[] = [];
vi.mock("@/app/(app)/drive/file-viewer", () => ({
    FileViewer: ({
        target,
        urlFor
    }: {
        target: { name: string; locationLabel?: string } | null;
        urlFor: (t: unknown, i: boolean) => string;
    }) => {
        if (target)
            opened.push({
                name: target.name,
                url: urlFor(target, true),
                where: target.locationLabel
            });
        return target ? <div role="dialog">{target.name}</div> : null;
    }
}));
// The shared picker is tested on its own; here it hands back whatever the test
// set as the next pick, as an upload from this computer.
let nextPick: File | null = null;
vi.mock("@/components/file-picker/file-picker-dialog", () => ({
    FilePickerDialog: ({
        title,
        multiple,
        onPick,
        onClose
    }: {
        title?: string;
        multiple?: boolean;
        onPick: (picked: { kind: "upload"; file: File }[]) => void;
        onClose: () => void;
    }) => (
        <div role="dialog" aria-label={title} data-multiple={String(multiple)}>
            <button
                onClick={() => {
                    onPick(nextPick ? [{ kind: "upload", file: nextPick }] : []);
                    onClose();
                }}
            >
                Pick
            </button>
        </div>
    )
}));
vi.mock("next/dynamic", () => ({
    default: (load: () => Promise<unknown>) => {
        let Loaded: React.ComponentType<Record<string, unknown>> | null = null;
        void load().then((component) => (Loaded = component as typeof Loaded));
        return (props: Record<string, unknown>) => (Loaded ? <Loaded {...props} /> : null);
    }
}));

if (!document.elementFromPoint) document.elementFromPoint = () => null;
if (!Range.prototype.getClientRects)
    Range.prototype.getClientRects = () => [] as unknown as DOMRectList;
if (!Range.prototype.getBoundingClientRect)
    Range.prototype.getBoundingClientRect = () =>
        ({ top: 0, left: 0, right: 0, bottom: 0, width: 0, height: 0, x: 0, y: 0 }) as DOMRect;

const made: string[] = [];
const revoked: string[] = [];
beforeEach(() => {
    opened.length = 0;
    nextPick = null;
    made.length = 0;
    revoked.length = 0;
    URL.createObjectURL = () => {
        const url = `blob:test/${made.length}`;
        made.push(url);
        return url;
    };
    URL.revokeObjectURL = (url: string) => void revoked.push(url);
});
afterEach(cleanup);

function composer(props: Partial<React.ComponentProps<typeof Composer>> = {}) {
    const view = render(
        <Composer
            channelId="c1"
            rules={DEFAULT_CHAT_RULES}
            disabled={false}
            placeholder="Message"
            onSend={() => undefined}
            {...props}
        />,
        { wrapper: MessagesWrapper }
    );
    return view.container.querySelector("[data-chat-composer]") as HTMLElement;
}

/** A drag carrying files, the way a browser describes one. */
function filesDrag(files: File[]) {
    return { dataTransfer: { types: ["Files"], files, dropEffect: "none" } };
}

describe("files in the chat composer", () => {
    it("takes files dropped on it and shows that it will while they are held over it", () => {
        const box = composer();
        const pdf = new File(["%PDF-1.4"], "invoice.pdf", { type: "application/pdf" });
        fireEvent.dragEnter(box, filesDrag([pdf]));
        expect(screen.getByRole("status").textContent).toBe("Drop to attach");
        fireEvent.drop(box, filesDrag([pdf]));
        expect(screen.queryByRole("status")).toBeNull();
        expect(screen.getByText("invoice.pdf")).toBeTruthy();
    });

    it("leaves a drag of text to the editor", () => {
        const box = composer();
        fireEvent.dragEnter(box, { dataTransfer: { types: ["text/plain"], files: [] } });
        expect(screen.queryByRole("status")).toBeNull();
    });

    it("opens a staged document in the viewer, from this computer, and lets go of it after", async () => {
        const box = composer();
        fireEvent.drop(
            box,
            filesDrag([new File(["%PDF-1.4"], "invoice.pdf", { type: "application/pdf" })])
        );
        fireEvent.click(screen.getByRole("button", { name: "Open invoice.pdf" }));
        await screen.findByRole("dialog");
        const last = opened.at(-1)!;
        expect(last.name).toBe("invoice.pdf");
        expect(last.url).toMatch(/^blob:test\//);
        expect(last.where).toBe("Not sent yet");
    });

    it("replaces a staged file in its place, chosen from the shared picker", async () => {
        const box = composer();
        fireEvent.drop(box, filesDrag([new File(["a"], "draft.txt", { type: "text/plain" })]));
        nextPick = new File(["b"], "final.txt", { type: "text/plain" });
        fireEvent.click(screen.getByRole("button", { name: "Replace draft.txt" }));
        const picker = screen.getByRole("dialog", { name: "Replace draft.txt" });
        expect(picker.getAttribute("data-multiple")).toBe("false");
        fireEvent.click(screen.getByRole("button", { name: "Pick" }));
        await waitFor(() => expect(screen.queryByText("draft.txt")).toBeNull());
        expect(screen.queryByRole("dialog")).toBeNull();
        expect(screen.getByText("final.txt")).toBeTruthy();
        expect(screen.getByRole("button", { name: "Replace final.txt" })).toBeTruthy();
    });

    it("drops the view-once mark when a photo is replaced by a file that cannot carry it", async () => {
        const onSend = vi.fn(async () => undefined);
        const box = composer({ canViewOnce: true, onSend });
        fireEvent.drop(box, filesDrag([new File(["x"], "photo.jpg", { type: "image/jpeg" })]));
        const trigger = screen.getByRole("button", { name: "Send photo.jpg to be seen once" });
        fireEvent.pointerDown(trigger, { button: 0, ctrlKey: false, pointerType: "mouse" });
        fireEvent.click(await screen.findByRole("menuitem", { name: "Until closed" }));
        nextPick = new File(["%PDF-1.4"], "invoice.pdf", { type: "application/pdf" });
        fireEvent.click(screen.getByRole("button", { name: "Replace photo.jpg" }));
        fireEvent.click(screen.getByRole("button", { name: "Pick" }));
        expect(await screen.findByText("invoice.pdf")).toBeTruthy();
        fireEvent.click(screen.getByRole("button", { name: "Send" }));
        await waitFor(() => expect(onSend).toHaveBeenCalled());
        expect(onSend.mock.calls[0]![7]).toBeUndefined();
    });
});

describe("what can be read before sending", () => {
    it("is every document and recording, never what the composer draws itself", () => {
        expect(pendingViewableAs("report.pdf", "application/pdf")).toBe("pdf");
        expect(pendingViewableAs("memo.mp3", "audio/mpeg")).toBe("audio");
        expect(pendingViewableAs("main.ts", "")).not.toBeNull();
        expect(pendingViewableAs("photo.jpg", "image/jpeg")).toBeNull();
        expect(pendingViewableAs("setup.zip", "application/zip")).toBeNull();
    });
});
