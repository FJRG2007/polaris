// @vitest-environment jsdom
/**
 * Every change to a note is drawn before the server answers, and taken back,
 * with the reason, when the server refuses it. Nothing here fetches the page
 * again: the screen used to call `router.refresh()` after every action.
 */

import { MessagesWrapper } from "../setup/i18n";
import type { AppWrite } from "@/lib/offline/app-writes";
import type { ShelfData } from "@/app/(app)/notes/note-tree";
import type { NoteSummary, NoteView } from "@/lib/notes/note-service";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

const NOTE = "0193b0f0-0000-7000-8000-000000000021";
const OTHER = "0193b0f0-0000-7000-8000-000000000022";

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
vi.mock("@/components/rich-text/rich-text-editor", () => ({
    RichTextEditor: ({ value }: { value: string }) => <textarea aria-label="body" value={value} readOnly />
}));

/** Each write waits until the test answers it. */
const answers: { op: string; input: unknown; answer: (value: unknown) => void }[] = [];
vi.mock("@/lib/poll-fetch", () => ({
    readPoll: vi.fn(async () => null),
    sendAction: vi.fn(
        (_path: string, body: { op: string; input: unknown }) =>
            new Promise((resolve) => answers.push({ op: body.op, input: body.input, answer: resolve }))
    )
}));
vi.mock("@/app/(app)/notes/actions", () => ({}));

const { NotesView } = await import("@/app/(app)/notes/notes-view");
const { shelvesAsShown } = await import("@/app/(app)/notes/offline-tree");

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
const row = (id: string, title: string): NoteSummary => ({
    id,
    title,
    excerpt: "",
    pinned: false,
    parentId: null,
    folderId: null,
    depth: 0,
    hasChildren: false,
    updatedAt: note.updatedAt
});
const shelves: ShelfData[] = [{ space: null, folders: [], notes: [row(NOTE, note.title), row(OTHER, "Release notes")] }];

beforeEach(() => {
    window.history.replaceState(null, "", `/notes?note=${NOTE}`);
    answers.length = 0;
    router.refresh.mockClear();
    router.push.mockClear();
});
afterEach(cleanup);

describe("the open note's buttons", () => {
    it("pins at once and keeps it when the server agrees, with no page fetched", async () => {
        render(<NotesView shelves={shelves} note={note} />, { wrapper: MessagesWrapper });
        fireEvent.click(screen.getByRole("button", { name: "Pin this note" }));
        expect(await screen.findByRole("button", { name: "Unpin this note" })).toBeTruthy();
        await waitFor(() => expect(answers.map((entry) => entry.op)).toEqual(["update"]));
        await act(async () => answers[0]!.answer({}));
        expect(screen.getByRole("button", { name: "Unpin this note" })).toBeTruthy();
        expect(router.refresh).not.toHaveBeenCalled();
        expect(router.push).not.toHaveBeenCalled();
    });

    it("takes the pin back, and says why, when the server refuses", async () => {
        render(<NotesView shelves={shelves} note={note} />, { wrapper: MessagesWrapper });
        fireEvent.click(screen.getByRole("button", { name: "Pin this note" }));
        await waitFor(() => expect(answers).toHaveLength(1));
        await act(async () => answers[0]!.answer({ error: "You may only read this notebook." }));
        expect(await screen.findByText("You may only read this notebook.")).toBeTruthy();
        expect(screen.getByRole("button", { name: "Pin this note" })).toBeTruthy();
    });

    it("archives the open note at once, and opens it again when refused", async () => {
        render(<NotesView shelves={shelves} note={note} />, { wrapper: MessagesWrapper });
        fireEvent.click(screen.getByRole("button", { name: "Archive this note" }));
        await waitFor(() => expect(answers.map((entry) => entry.op)).toEqual(["update"]));
        expect(screen.queryByLabelText("Note title")).toBeNull();
        expect(screen.queryByText("Migration plan")).toBeNull();
        await act(async () => answers[0]!.answer({ error: "Not now." }));
        expect(await screen.findByLabelText("Note title")).toBeTruthy();
        expect(window.location.search).toBe(`?note=${NOTE}`);
    });
});

describe("a new note", () => {
    it("is in the tree and open before the server has it", async () => {
        render(<NotesView shelves={shelves} note={note} />, { wrapper: MessagesWrapper });
        fireEvent.click(screen.getAllByRole("button", { name: "New note" })[0]!);
        await waitFor(() => expect(answers.map((entry) => entry.op)).toEqual(["create"]));
        const made = (answers[0]!.input as { id: string }).id;
        expect(window.location.search).toBe(`?note=${made}`);
        expect((screen.getByLabelText("Note title") as HTMLInputElement).value).toBe("Untitled");
        await act(async () => answers[0]!.answer({ id: made }));
        expect(router.refresh).not.toHaveBeenCalled();
    });
});

describe("the page header", () => {
    it("shows a chosen icon at once and takes it back when refused", async () => {
        render(<NotesView shelves={shelves} note={note} />, { wrapper: MessagesWrapper });
        fireEvent.click(screen.getByRole("button", { name: "Add icon" }));
        const pick = await screen.findByRole("button", { name: String.fromCodePoint(0x1f4a1) });
        fireEvent.click(pick);
        await waitFor(() => expect(answers.map((entry) => entry.op)).toEqual(["update"]));
        expect(answers[0]!.input).toEqual({ noteId: NOTE, icon: String.fromCodePoint(0x1f4a1) });
        expect(await screen.findByRole("button", { name: "Change icon" })).toBeTruthy();
        await act(async () => answers[0]!.answer({ error: "Not now." }));
        expect(await screen.findByText("Not now.")).toBeTruthy();
        expect(screen.queryByRole("button", { name: "Change icon" })).toBeNull();
    });
});

describe("the quick switcher", () => {
    it("opens on Ctrl+P and opens the note picked by name", async () => {
        render(<NotesView shelves={shelves} note={note} />, { wrapper: MessagesWrapper });
        fireEvent.keyDown(window, { key: "p", code: "KeyP", ctrlKey: true });
        const search = await screen.findByRole("combobox", { name: "Search notes by title" });
        fireEvent.change(search, { target: { value: "relese" } });
        expect(await screen.findByRole("option", { name: /Release notes/ })).toBeTruthy();
        fireEvent.keyDown(search, { key: "Enter" });
        await waitFor(() => expect(window.location.search).toBe(`?note=${OTHER}`));
        expect(screen.queryByRole("combobox")).toBeNull();
    });

    it("makes a note with what was typed when nothing matches", async () => {
        render(<NotesView shelves={shelves} note={note} />, { wrapper: MessagesWrapper });
        fireEvent.keyDown(window, { key: "p", code: "KeyP", ctrlKey: true });
        const search = await screen.findByRole("combobox", { name: "Search notes by title" });
        fireEvent.change(search, { target: { value: "Quarterly goals" } });
        fireEvent.keyDown(search, { key: "Enter" });
        await waitFor(() => expect(answers.map((entry) => entry.op)).toEqual(["create"]));
        expect((answers[0]!.input as { title: string }).title).toBe("Quarterly goals");
    });
});

describe("shelvesAsShown", () => {
    const write = (kind: string, target: string, payload: unknown): AppWrite => ({
        key: `${kind}-${target}`,
        kind,
        target,
        payload,
        state: "pending",
        attempts: 0,
        createdAt: "2026-08-06T10:01:00.000Z"
    });

    it("draws what this page sent as done, with no waiting mark", () => {
        const [shelf] = shelvesAsShown(shelves, [], [write("note.update", OTHER, { noteId: OTHER, title: "Renamed" })]);
        const renamed = shelf!.notes.find((entry) => entry.id === OTHER) as NoteSummary & { offline?: string };
        expect(renamed.title).toBe("Renamed");
        expect(renamed.offline).toBeUndefined();
    });

    it("keeps the waiting mark on what the device still holds", () => {
        const kept = write("note.update", OTHER, { noteId: OTHER, title: "Renamed" });
        const [shelf] = shelvesAsShown(shelves, [kept], [kept]);
        expect((shelf!.notes.find((entry) => entry.id === OTHER) as { offline?: string }).offline).toBe("pending");
    });
});
