/**
 * The trash's rules that are not a single query: which of its notes a reader
 * may delete for good, and the notes it has kept long enough.
 *
 * Server only, and never exported from an actions file: both take the caller
 * as an argument, which only the server may decide.
 */

import * as access from "@/lib/notes/access";
import { dropGrantsFor } from "@/lib/access/grants";
import * as notes from "@/lib/notes/note-service";

/** The notes of `ids` this caller may delete: a member of their notebook, or
 *  the owner of their private shelf. */
export async function deletableNotes(caller: access.NoteActor, ids: readonly string[]): Promise<string[]> {
    const allowed: string[] = [];
    for (const id of ids) {
        const may = await access.requireNote(caller, id, "member").then(
            () => true,
            () => false
        );
        if (may) allowed.push(id);
    }
    return allowed;
}

/**
 * What has been in the trash longer than `TRASH_DAYS`, gone for good. Run when
 * the trash is opened, so it empties itself without a job of its own.
 */
export async function expireTrash(caller: access.NoteActor, spaceIds: readonly string[]): Promise<void> {
    const allowed = await deletableNotes(caller, await notes.expiredTrash(caller.id, spaceIds));
    if (allowed.length === 0) return;
    await notes.deleteTrashed(allowed);
    await dropGrantsFor("note.note", allowed);
}
