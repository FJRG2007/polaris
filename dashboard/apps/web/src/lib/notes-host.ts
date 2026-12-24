/**
 * Notes as any app links to it: a few notes by id, a search by title, the
 * shelves a note can be written on, and writing one. Each answer is what the
 * account may see in Notes itself; one without `notes.use` gets nothing and
 * may write nothing. The same checks the CRM's record notes use.
 *
 * Server-only.
 */

import { prisma } from "@polaris/db";
import type { OrgActor } from "@/lib/orgs/org-service";
import { crmCreateNote, crmNoteShelves, crmNotesByIds, crmReach, type CrmNote, type CrmNoteShelf } from "@/lib/crm-host";

export type LinkedNote = CrmNote;
export type NoteShelf = CrmNoteShelf;

/** Whether this account may use Notes at all. */
export async function mayUseNotes(actor: OrgActor): Promise<boolean> {
    return (await crmReach(actor)).notes;
}

/** Some notes by id, in the order given, leaving out any it may not read. */
export async function notesByIds(actor: OrgActor, ids: readonly string[]): Promise<LinkedNote[]> {
    return crmNotesByIds(actor, ids);
}

/** Notes whose title has `query`, newest first, at most `limit` (up to 20), as far as this account may read them. */
export async function searchNotes(actor: OrgActor, query: string, limit = 10): Promise<LinkedNote[]> {
    if (!(await mayUseNotes(actor))) return [];
    const access = await import("@/lib/notes/access");
    const spaces = await access.visibleSpaceIds(actor);
    const words = query.trim().slice(0, 120);
    const rows = await prisma.note.findMany({
        where: {
            archived: false,
            OR: [{ spaceId: null, userId: actor.id }, { spaceId: { in: spaces } }],
            ...(words ? { title: { contains: words, mode: "insensitive" as const } } : {})
        },
        orderBy: { updatedAt: "desc" },
        take: Math.min(20, Math.max(1, limit)),
        select: { id: true }
    });
    return crmNotesByIds(actor, rows.map((row) => row.id));
}

/** Where this account may write a note; null when it may not use Notes. */
export async function noteShelves(actor: OrgActor): Promise<NoteShelf[] | null> {
    return crmNoteShelves(actor);
}

/** Writes a note on `spaceId` (null is the writer's own), or says why not. */
export async function createNote(actor: OrgActor, input: { title: string; body: string; spaceId: string | null }): Promise<{ id: string } | { refused: string }> {
    return crmCreateNote(actor, input);
}
