/**
 * One note as the notes screen opens it: the note, whether it was reached
 * through a share of its own rather than its shelf, and what links to it.
 *
 * Read by the page for the note in the address, and by `/api/notes/open` for
 * every note opened after that without fetching the page again.
 */

import * as access from "@/lib/notes/access";
import { getNote, type NoteView } from "@/lib/notes/note-service";
import { listBacklinks, type Backlink } from "@/lib/notes/link-service";

export interface OpenedNote {
    readonly view: NoteView;
    /** Opened through a share of this one note rather than its shelf. */
    readonly shared: "view" | "edit" | null;
    readonly backlinks: readonly Backlink[];
}

/** The note, if this reader may open it. A refusal reads as no note rather
 *  than as an error: a stale link is a link, not a fault. */
export async function openable(actor: access.NoteActor, noteId: string): Promise<OpenedNote | null> {
    let shared: "view" | "edit" | null = null;
    try {
        await access.requireNote(actor, noteId, "guest");
    } catch {
        // Not on a shelf this reader reaches: shared with them on its own, or nothing.
        shared = await access.sharedNote(actor, noteId);
        if (!shared) return null;
    }
    const [view, backlinks] = await Promise.all([getNote(noteId), listBacklinks(actor, noteId)]);
    return view ? { view, shared, backlinks } : null;
}
