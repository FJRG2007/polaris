/**
 * The shares on notes that change notebook.
 *
 * A grant carries the organization that owns what it is on, so that one can list
 * the outsiders it lends things to and take a leaver's grants back. A note moving
 * to a notebook of another organization, or to somebody's own shelf, has another
 * owner from then on.
 */

import { prisma, type Prisma } from "@polaris/db";

/**
 * The write that names the new owner on every grant over these notes, for the
 * transaction that moves them. None when the notebook stays the same.
 */
export async function movedNoteGrants(
    noteIds: readonly string[],
    from: string | null,
    to: string | null
): Promise<Prisma.PrismaPromise<unknown>[]> {
    if (from === to || noteIds.length === 0) return [];
    const space = to
        ? await prisma.noteSpace.findUnique({ where: { id: to }, select: { orgId: true } })
        : null;
    return [
        prisma.accessGrant.updateMany({
            where: { subjectType: "note.note", subjectId: { in: [...noteIds] } },
            data: { orgId: space?.orgId ?? null }
        })
    ];
}
