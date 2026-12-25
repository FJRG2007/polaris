// @vitest-environment jsdom
/**
 * Deleting the open note while its autosave is still waiting.
 *
 * The screen froze here: the autosave revalidated and refreshed the whole page
 * on every save, the delete queued behind those, the confirmation stayed up
 * with nothing on it changing, and once the delete did land the note's unsaved
 * words were sent after it, to a note that was no longer there. These hold the
 * fix: the dialog closes and the note leaves at once, nothing is saved for a
 * deleted note, and a save never refreshes the page.
 */

import { MessagesWrapper } from "../setup/i18n";
import type { ShelfData } from "@/app/(app)/notes/note-tree";
import type { NoteSummary, NoteView } from "@/lib/notes/note-service";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";

const NOTE = "0193b0f0-0000-7000-8000-000000000011";

const router = { refresh: vi.fn(), push: vi.fn(), replace: vi.fn() };
vi.mock("next/navigation", () => ({
    useRouter: () => router,
    usePathname: () => "/notes",
    useSearchParams: () => new URLSearchParams(window.location.search)
}));
vi.mock("@/components/access/share-dialog", () => ({ ShareDialog: () => null }));
vi.mock("@/app/(app)/mention-actions", () => ({
    searchMentionsAction: async () => ({ results: [] }),
    resolveReferencesAction: async () => ({ labels: {} })
}));
// The editor is not what is under test; a plain field stands in for it.
vi.mock("@/components/rich-text/rich-text-editor", () => ({
    RichTextEditor: ({ value, onChange }: { value: string; onChange?: (next: string) => void }) => (
        <textarea aria-label="body" value={value} onChange={(event) => onChange?.(event.target.value)} />
    )
}));

let finishDelete: (answer: { error?: string }) => void = () => undefined;
const saveNoteTextAction = vi.fn(async () => ({ updatedAt: new Date().toISOString() }));
const deleteNoteAction = vi.fn(
    () =>
        new Promise<{ error?: string }>((resolve) => {
            finishDelete = resolve;
        })
);
// Every note write goes through one route (`/api/notes/write`).
vi.mock("@/lib/poll-fetch", () => ({
    readPoll: vi.fn(async () => null),
    sendAction: vi.fn(async (path: string, body: { op: string; input: unknown }) => {
        if (path !== "/api/notes/write") return {};
        if (body.op === "text") return saveNoteTextAction();
        if (body.op === "delete") return deleteNoteAction();
        return {};
    })
}));
vi.mock("@/app/(app)/notes/actions", () => ({}));

const { NotesView } = await import("@/app/(app)/notes/notes-view");

const note: NoteView = {
    id: NOTE,
    title: "Migration plan",
    body: "Move the edge first.",
    pinned: false,
    parentId: null,
    spaceId: null,
    folderId: null,
    updatedAt: "2026-08-06T10:00:00.000Z"
};
const summary: NoteSummary = {
    id: NOTE,
    title: note.title,
    excerpt: note.body,
    pinned: false,
    parentId: null,
    folderId: null,
    depth: 0,
    hasChildren: false,
    updatedAt: note.updatedAt
};
const shelves: ShelfData[] = [{ space: null, folders: [], notes: [summary] }];

function draw() {
    return render(<NotesView shelves={shelves} note={note} />, { wrapper: MessagesWrapper });
}

/** Longer than the pause before an autosave (SAVE_AFTER). */
const pastTheSave = () => act(() => new Promise((resolve) => setTimeout(resolve, 1_100)));

beforeEach(() => {
    window.history.replaceState(null, "", `/notes?note=${NOTE}`);
    router.refresh.mockClear();
    router.push.mockClear();
    saveNoteTextAction.mockClear();
    deleteNoteAction.mockClear();
});
afterEach(cleanup);

describe("deleting the open note", () => {
    it("closes the dialog and leaves the note before the server answers, and never saves it after", async () => {
        draw();
        // Typed, and the autosave is waiting.
        fireEvent.change(screen.getByLabelText("Note title"), { target: { value: "Migration plan v2" } });

        fireEvent.click(screen.getByRole("button", { name: "Delete this note" }));
        const dialog = await screen.findByRole("dialog");
        fireEvent.click(within(dialog).getByRole("button", { name: "Delete note" }));

        // The delete is still on its way, and the screen has already moved on.
        await waitFor(() => expect(deleteNoteAction).toHaveBeenCalledTimes(1));
        expect(screen.queryByRole("dialog")).toBeNull();
        expect(screen.queryByLabelText("Note title")).toBeNull();
        expect(window.location.search).toBe("");

        await pastTheSave();
        expect(saveNoteTextAction).not.toHaveBeenCalled();

        await act(async () => finishDelete({}));
        await pastTheSave();
        expect(saveNoteTextAction).not.toHaveBeenCalled();
        expect(router.push).not.toHaveBeenCalled();
    });

    it("opens the note again, with why, when the delete is refused", async () => {
        draw();
        fireEvent.click(screen.getByRole("button", { name: "Delete this note" }));
        fireEvent.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "Delete note" }));
        await waitFor(() => expect(deleteNoteAction).toHaveBeenCalledTimes(1));

        await act(async () => finishDelete({ error: "You may only read this notebook." }));
        expect(await screen.findByText("You may only read this notebook.")).toBeTruthy();
        expect(window.location.search).toBe(`?note=${NOTE}`);
        expect(screen.getByLabelText("Note title")).toBeTruthy();
    });
});

describe("the autosave", () => {
    it("saves what was typed without fetching the page again", async () => {
        draw();
        fireEvent.change(screen.getByLabelText("Note title"), { target: { value: "Migration plan v2" } });
        await pastTheSave();
        await waitFor(() => expect(saveNoteTextAction).toHaveBeenCalledTimes(1));
        await pastTheSave();
        expect(router.refresh).not.toHaveBeenCalled();
    });
});
