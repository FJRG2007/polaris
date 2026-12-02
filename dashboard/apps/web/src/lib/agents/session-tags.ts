/**
 * A person's own labels on the Code sessions they started.
 *
 * Tags belong to the session's starter and to nobody else: every read and
 * write names `startedById`, so a session somebody else started - even one on
 * a repository this person owns - is never tagged or listed from here. A
 * session's tags change by compare-and-set on the array it was read with, so
 * two tabs adding at once both land rather than the slower one winning; a
 * rename or a delete across every session is one statement, bounded by the
 * starter's own index whatever the count.
 *
 * Server-only.
 */

import { Prisma, prisma } from "@polaris/db";
import { SESSION_TAG_LIST_MAX, nextTags, normalizeTag } from "@/lib/agents/session-lifecycle-shared";

/** Why a tag change was refused, as a code the screen words itself. */
export type TagRefusal = "notFound" | "tooMany" | "busy";

/**
 * Add and remove tags on one of the person's sessions. Answers the tags it
 * now has, or why not.
 */
export async function editSessionTags(
    userId: string,
    sessionId: string,
    change: { add?: readonly string[]; remove?: readonly string[] }
): Promise<{ tags: string[] } | { refusal: TagRefusal }> {
    for (let attempt = 0; attempt < 4; attempt++) {
        const row = await prisma.agentSession.findFirst({
            where: { id: sessionId, startedById: userId },
            select: { tags: true }
        });
        if (!row) return { refusal: "notFound" };
        const next = nextTags(row.tags, change.add ?? [], change.remove ?? []);
        if (!next) return { refusal: "tooMany" };
        if (next.length === row.tags.length && next.every((tag, at) => tag === row.tags[at])) return { tags: next };
        const moved = await prisma.agentSession.updateMany({
            where: { id: sessionId, startedById: userId, tags: { equals: row.tags } },
            data: { tags: next }
        });
        if (moved.count > 0) return { tags: next };
    }
    return { refusal: "busy" };
}

/**
 * Rename a tag on every session the person started: the old one goes, the new
 * one is there once. One statement, scoped to the starter.
 */
export async function renameTag(userId: string, from: string, to: string): Promise<number> {
    const old = normalizeTag(from);
    const next = normalizeTag(to);
    if (old === next) return 0;
    return prisma.$executeRaw(Prisma.sql`
        UPDATE "AgentSession"
        SET "tags" = array_append(array_remove(array_remove("tags", ${old}), ${next}), ${next})
        WHERE "startedById" = ${userId}::uuid AND "tags" @> ARRAY[${old}]::text[]`);
}

/** Take a tag off every session the person started. */
export async function deleteTag(userId: string, tag: string): Promise<number> {
    const old = normalizeTag(tag);
    return prisma.$executeRaw(Prisma.sql`
        UPDATE "AgentSession"
        SET "tags" = array_remove("tags", ${old})
        WHERE "startedById" = ${userId}::uuid AND "tags" @> ARRAY[${old}]::text[]`);
}

/** The distinct tags on the person's sessions, alphabetical, bounded. */
export async function listTags(userId: string): Promise<string[]> {
    const rows = await prisma.$queryRaw<{ tag: string }[]>(Prisma.sql`
        SELECT DISTINCT t AS tag
        FROM "AgentSession", unnest("tags") AS t
        WHERE "startedById" = ${userId}::uuid AND cardinality("tags") > 0
        ORDER BY t
        LIMIT ${SESSION_TAG_LIST_MAX}`);
    return rows.map((row) => row.tag);
}
