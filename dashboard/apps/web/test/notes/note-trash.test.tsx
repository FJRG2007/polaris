// @vitest-environment jsdom
/**
 * The trash: a restore or a delete for good leaves the list at once and comes
 * back with the reason when refused; emptying it asks first.
 */

import { MessagesWrapper } from "../setup/i18n";
import type { TrashedNote } from "@/lib/notes/note-service";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";

const FIRST = "0193b0f0-0000-7000-8000-000000000031";
const SECOND = "0193b0f0-0000-7000-8000-000000000032";

let answer: (value: { error?: string }) => void = () => undefined;
const restoreNoteAction = vi.fn((_noteId: string) => new Promise<{ error?: string }>((resolve) => (answer = resolve)));
const deleteForeverAction = vi.fn(async () => ({}));
const emptyTrashAction = vi.fn(async () => ({ deleted: 2 }));
// Every trash write goes through the note write route, kept alive past the page.
vi.mock("@/lib/poll-fetch", () => ({
    sendAction: vi.fn(async (path: string, body: { op: string; input?: { noteId: string } }, _signal: unknown, keepalive?: boolean) => {
        if (path !== "/api/notes/write" || !keepalive) throw new Error(`unexpected write to ${path}`);
        if (body.op === "restore") return restoreNoteAction(body.input!.noteId);
        if (body.op === "purge") return deleteForeverAction();
        if (body.op === "empty") return emptyTrashAction();
        throw new Error(`unexpected op ${body.op}`);
    })
}));

const { TrashView } = await import("@/app/(app)/notes/trash/trash-view");

const notes: TrashedNote[] = [
    { id: FIRST, title: "Migration plan", icon: null, trashedAt: "2026-08-06T10:00:00.000Z" },
    { id: SECOND, title: "Release notes", icon: null, trashedAt: "2026-08-05T10:00:00.000Z" }
];

beforeEach(() => {
    restoreNoteAction.mockClear();
    deleteForeverAction.mockClear();
    emptyTrashAction.mockClear();
});
afterEach(cleanup);

describe("the trash", () => {
    it("restores at once, and puts the note back with the reason when refused", async () => {
        render(<TrashView notes={notes} />, { wrapper: MessagesWrapper });
        fireEvent.click(screen.getByRole("button", { name: "Restore Migration plan" }));
        expect(screen.queryByText("Migration plan")).toBeNull();
        expect(restoreNoteAction).toHaveBeenCalledWith(FIRST);
        await act(async () => answer({ error: "Not now." }));
        expect(await screen.findByText("Not now.")).toBeTruthy();
        expect(screen.getByText("Migration plan")).toBeTruthy();
    });

    it("asks before emptying, then empties", async () => {
        render(<TrashView notes={notes} />, { wrapper: MessagesWrapper });
        fireEvent.click(screen.getByRole("button", { name: "Empty trash" }));
        expect(emptyTrashAction).not.toHaveBeenCalled();
        const dialog = await screen.findByRole("dialog");
        fireEvent.click(within(dialog).getByRole("button", { name: "Empty trash" }));
        await waitFor(() => expect(emptyTrashAction).toHaveBeenCalledTimes(1));
        expect(await screen.findByText("The trash is empty.")).toBeTruthy();
    });
});
