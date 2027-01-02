/**
 * Collections and their sources, for the screens and the actions. Every
 * function asks `access.ts` about the account it is given.
 *
 * Server-only.
 */

import * as shared from "./shared";
import { prisma } from "@polaris/db";
import { db, type SourceRecord } from "./db";
import { knowledgeRole, reachableKnowledge } from "./access";

/** A refusal named in `polar.knowledge.refusals`. */
export class KnowledgeRefusal extends Error {
    public constructor(public readonly code: "gone" | "not_allowed" | "full" | "database" | "web") {
        super(code);
        this.name = "KnowledgeRefusal";
    }
}

async function need(userId: string, id: string, minimum: shared.KnowledgeRole) {
    const role = await knowledgeRole(userId, id);
    if (!role) throw new KnowledgeRefusal("gone");
    const rank = { view: 1, edit: 2, owner: 3 };
    if (rank[role] < rank[minimum]) throw new KnowledgeRefusal("not_allowed");
    return role;
}

/** The first search model this person holds a key for, or null: words alone. */
export async function usableSearchModels(userId: string): Promise<string[]> {
    const [{ polarAccessFor, polarKeySources }, { usableFamilies }] = await Promise.all([
        import("@/lib/polar/access"),
        import("@/lib/polar/gateway/embeddings")
    ]);
    const held = await polarKeySources(userId, await polarAccessFor(userId));
    return usableFamilies(held).map((family) => family.id);
}

function stateOf(states: Map<string, number>): shared.KnowledgeRow["state"] {
    if (states.size === 0) return "empty";
    for (const state of ["reading", "waiting", "failed"] as const) if (states.has(state)) return state;
    return "ready";
}

/** The collections this account reaches, its own filtered to the open shelf. */
export async function listKnowledge(userId: string, orgId: string | null): Promise<shared.KnowledgeRow[]> {
    const reach = await reachableKnowledge(userId);
    const ids = [...reach.keys()];
    if (ids.length === 0) return [];
    const [bases, states, grants] = await Promise.all([
        prisma.$queryRawUnsafe<
            { id: string; name: string; description: string; orgId: string | null; ownerName: string | null }[]
        >(
            `SELECT k."id", k."name", k."description", k."orgId", u."name" AS "ownerName"
               FROM "PolarKnowledge" k JOIN "User" u ON u."id" = k."ownerId"
              WHERE k."id" = ANY($1::uuid[]) ORDER BY lower(k."name")`,
            ids
        ),
        prisma.$queryRawUnsafe<{ knowledgeId: string; status: string; count: number }[]>(
            `SELECT "knowledgeId", "status", count(*)::int AS "count" FROM "PolarKnowledgeSource"
              WHERE "knowledgeId" = ANY($1::uuid[]) GROUP BY 1, 2`,
            ids
        ),
        prisma.accessGrant.findMany({
            where: { subjectType: "polar.knowledge", subjectId: { in: ids } },
            select: { subjectId: true }
        })
    ]);
    const byBase = new Map<string, Map<string, number>>();
    for (const row of states) {
        const map = byBase.get(row.knowledgeId) ?? new Map<string, number>();
        map.set(row.status, row.count);
        byBase.set(row.knowledgeId, map);
    }
    const shares = new Map<string, number>();
    for (const grant of grants) shares.set(grant.subjectId, (shares.get(grant.subjectId) ?? 0) + 1);
    return bases
        .filter((base) => reach.get(base.id) !== "owner" || base.orgId === orgId)
        .map((base) => {
            const map = byBase.get(base.id) ?? new Map<string, number>();
            const role = reach.get(base.id)!;
            return {
                id: base.id,
                name: base.name,
                description: base.description,
                role,
                sources: [...map.values()].reduce((sum, count) => sum + count, 0),
                state: stateOf(map),
                ownerName: role === "owner" ? null : base.ownerName,
                sharedWith: role === "owner" ? (shares.get(base.id) ?? 0) : 0
            };
        });
}

export async function createKnowledge(
    userId: string,
    orgId: string | null,
    input: { name: string; description: string }
): Promise<string> {
    if ((await db.polarKnowledge.count({ where: { ownerId: userId } })) >= shared.KNOWLEDGE_MOST)
        throw new KnowledgeRefusal("full");
    const [family = null] = await usableSearchModels(userId);
    const row = await db.polarKnowledge.create({
        data: { ownerId: userId, orgId, name: input.name, description: input.description, family },
        select: { id: true }
    });
    return row.id;
}

export async function knowledgeDetail(userId: string, id: string): Promise<shared.KnowledgeDetail | null> {
    const role = await knowledgeRole(userId, id);
    if (!role) return null;
    const row = await db.polarKnowledge.findUnique({
        where: { id },
        select: { id: true, name: true, description: true, refreshMinutes: true, family: true }
    });
    if (!row) return null;
    return { ...row, role, families: role === "owner" ? await usableSearchModels(userId) : [] };
}

export async function updateKnowledge(
    userId: string,
    input: { id: string; name?: string; description?: string; refreshMinutes?: number; family?: string | null }
): Promise<void> {
    await need(userId, input.id, "owner");
    const { id, family, ...rest } = input;
    const now = await db.polarKnowledge.findUnique({ where: { id }, select: { family: true } });
    const changed = family !== undefined && family !== now?.family;
    if (changed && family !== null && !(await usableSearchModels(userId)).includes(family))
        throw new KnowledgeRefusal("not_allowed");
    await db.polarKnowledge.update({ where: { id }, data: { ...rest, ...(changed ? { family } : {}) } });
    if (!changed) return;
    // Vectors of one model mean nothing beside another's: all of it again.
    await prisma.$executeRawUnsafe(
        `UPDATE "PolarKnowledgeChunk" SET "embedding" = NULL, "signs" = NULL WHERE "knowledgeId" = $1::uuid`,
        id
    );
    await db.polarKnowledgeSource.updateMany({
        where: { knowledgeId: id },
        data: { status: "waiting", nextAt: new Date() }
    });
}

export async function deleteKnowledge(userId: string, id: string): Promise<void> {
    await need(userId, id, "owner");
    // Sources, passages and attachments go with the row.
    await db.polarKnowledge.deleteMany({ where: { id } });
    const { forgetSubject } = await import("@/lib/access/forget");
    await forgetSubject("polar.knowledge" as never, id);
}

function sourceRow(source: SourceRecord): shared.SourceRow {
    return {
        id: source.id,
        kind: source.kind as shared.SourceKind,
        label: source.label,
        status: source.status as shared.SourceState,
        error: (source.error || null) as shared.SourceError | null,
        bytes: source.bytes,
        readAt: source.readAt?.toISOString() ?? null
    };
}

const SOURCE_LISTED = {
    id: true,
    kind: true,
    label: true,
    status: true,
    error: true,
    bytes: true,
    readAt: true
} as const;

export async function listSources(
    userId: string,
    knowledgeId: string,
    cursor?: string
): Promise<{ rows: shared.SourceRow[]; next: string | null }> {
    await need(userId, knowledgeId, "view");
    const rows = await db.polarKnowledgeSource.findMany({
        where: { knowledgeId },
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        take: shared.SOURCES_PAGE + 1,
        ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
        select: SOURCE_LISTED
    });
    const page = rows.slice(0, shared.SOURCES_PAGE);
    return {
        rows: page.map(sourceRow),
        next: rows.length > page.length ? (page.at(-1)?.id ?? null) : null
    };
}

async function insert(
    userId: string,
    knowledgeId: string,
    source: { kind: shared.SourceKind; label: string; config: object; content?: Uint8Array }
): Promise<string> {
    await need(userId, knowledgeId, "edit");
    if ((await db.polarKnowledgeSource.count({ where: { knowledgeId } })) >= shared.SOURCES_MOST)
        throw new KnowledgeRefusal("full");
    const row = await db.polarKnowledgeSource.create({
        data: { ...source, knowledgeId, addedById: userId, nextAt: new Date() },
        select: { id: true }
    });
    return row.id;
}

export function addFile(userId: string, knowledgeId: string, name: string, bytes: Uint8Array): Promise<string> {
    return insert(userId, knowledgeId, { kind: "upload", label: name, config: {}, content: bytes });
}

const lastSegment = (path: string) => path.split("/").filter(Boolean).pop() ?? path;

/** What a new source is called; checks what can be checked before it waits. */
async function described(userId: string, input: shared.AddSource): Promise<{ label: string; config: object }> {
    const { kind: _kind, ...config } = input;
    switch (input.kind) {
        case "drive":
            return { label: lastSegment(input.path), config };
        case "text":
            return { label: input.title, config: { text: input.text } };
        case "note": {
            const note = await prisma.note.findFirst({
                where: { id: input.noteId, userId },
                select: { title: true }
            });
            return { label: note?.title || "Note", config };
        }
        case "web": {
            const { safeUrl } = await import("@/lib/safe-fetch");
            const url = safeUrl(input.url);
            if (!url) throw new KnowledgeRefusal("web");
            return { label: `${url.hostname}${url.pathname === "/" ? "" : url.pathname}`, config: { ...config, url: url.href } };
        }
        case "database": {
            const { singleRead } = await import("./read");
            if (!input.statement && input.tables.length === 0) throw new KnowledgeRefusal("database");
            if (input.statement && !singleRead(input.statement)) throw new KnowledgeRefusal("database");
            const { listOpenable } = await import("@/lib/data/connections");
            const found = (await listOpenable(userId)).find((row) => row.id === input.connectionId);
            if (!found) throw new KnowledgeRefusal("not_allowed");
            return { label: found.name, config };
        }
    }
}

export async function addSource(userId: string, knowledgeId: string, input: shared.AddSource): Promise<string> {
    await need(userId, knowledgeId, "edit");
    return insert(userId, knowledgeId, { kind: input.kind, ...(await described(userId, input)) });
}

export async function removeSource(userId: string, knowledgeId: string, sourceId: string): Promise<void> {
    await need(userId, knowledgeId, "edit");
    await db.polarKnowledgeSource.deleteMany({ where: { id: sourceId, knowledgeId } });
}

export async function refreshSource(userId: string, knowledgeId: string, sourceId: string): Promise<void> {
    await need(userId, knowledgeId, "edit");
    // A database or a web page is read with whoever added it: asking again
    // never borrows the asker's reach.
    await db.polarKnowledgeSource.updateMany({
        where: { id: sourceId, knowledgeId },
        data: { status: "waiting", error: "", nextAt: new Date() }
    });
}

export type LinkTarget = { agentId: string } | { projectId: string } | { threadId: string };

/** Whether the target is the account's own to attach to. */
async function ownsTarget(userId: string, target: LinkTarget): Promise<boolean> {
    const where = { ownerId: userId };
    if ("agentId" in target)
        return (await prisma.polarAgent.findFirst({ where: { id: target.agentId, ...where }, select: { id: true } })) !== null;
    if ("projectId" in target)
        return (await prisma.polarProject.findFirst({ where: { id: target.projectId, ...where }, select: { id: true } })) !== null;
    return (await prisma.polarThread.findFirst({ where: { id: target.threadId, userId }, select: { id: true } })) !== null;
}

/** The collections attached to a target that this account may read now. */
export async function attachedKnowledge(
    userId: string,
    targets: readonly LinkTarget[]
): Promise<{ id: string; name: string; description: string }[]> {
    if (targets.length === 0) return [];
    const links = await db.polarKnowledgeLink.findMany({ where: { OR: [...targets] }, select: { knowledgeId: true }, take: 100 });
    if (links.length === 0) return [];
    const reach = await reachableKnowledge(userId);
    const ids = [...new Set(links.map((link) => link.knowledgeId))].filter((id) => reach.has(id));
    return db.polarKnowledge.findMany({
        where: { id: { in: ids } },
        orderBy: { name: "asc" },
        select: { id: true, name: true, description: true }
    }) as Promise<{ id: string; name: string; description: string }[]>;
}

/** What the prompt says about attached collections; empty without any. */
export function attachedNote(rows: readonly { id: string; name: string; description: string }[]): string {
    if (rows.length === 0) return "";
    const line = (row: { id: string; name: string; description: string }) =>
        `- "${row.name.replace(/["\n]/g, " ")}" (id ${row.id})${row.description ? `: ${row.description.replace(/\n/g, " ")}` : ""}`;
    return [
        "Knowledge collections are attached here:",
        ...rows.map(line),
        "Before answering about their subjects, search them with knowledge_search, and cite each passage you use as a markdown link to its url."
    ].join("\n");
}

/** Replace what is attached to one target, with only what the account reads. */
export async function setAttached(userId: string, target: LinkTarget, ids: readonly string[]): Promise<void> {
    if (!(await ownsTarget(userId, target))) throw new KnowledgeRefusal("gone");
    const reach = await reachableKnowledge(userId);
    await db.polarKnowledgeLink.deleteMany({ where: target });
    const kept = [...new Set(ids)].filter((id) => reach.has(id)).slice(0, 20);
    if (kept.length > 0)
        await db.polarKnowledgeLink.createMany({
            data: kept.map((knowledgeId) => ({ ...target, knowledgeId })),
            skipDuplicates: true
        });
}
