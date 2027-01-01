/**
 * Polar's conversations. Every query names the owner, so a thread id from
 * somebody else's browser reads as a thread that does not exist.
 *
 * Messages are stored in the AI SDK's UI message shape, one row each; `parentId`
 * links a message to the one it follows, so an edited message is a sibling of
 * the one it replaced and both versions are kept.
 *
 * Server-only.
 */

import { randomUUID } from "node:crypto";
import type { UIMessage } from "ai";
import { prisma, Prisma } from "@polaris/db";
import { answerText, shownParts } from "@/lib/polar/control-tags";
import { FAILURE_PART, keepStoredFailures } from "@/lib/polar/provider-failure";
import { polarScope, type PolarOrg } from "@/lib/polar/shelf";
import { polarCodeTaskSchema, type PolarCodeTask } from "@/lib/polar/code-task";
import {
    keepSharedAttachments,
    discardPolarAttachments,
    linkPolarAttachments,
    threadAttachments
} from "@/lib/polar/attachments";
import {
    POLAR_SEARCH_PAGE,
    POLAR_THREAD_PAGE,
    queueSchema,
    withoutKeyOwner,
    type ModelChoice,
    type PolarProjectRow,
    type PolarThreadRow,
    type QueuedMessage,
    type ThreadView
} from "@/lib/polar/shared";

export type { PolarThreadRow } from "@/lib/polar/shared";

const ROW_SELECT = {
    id: true,
    title: true,
    updatedAt: true,
    pinnedAt: true,
    archivedAt: true,
    projectId: true
} as const;

type StoredRow = {
    id: string;
    title: string;
    updatedAt: Date;
    pinnedAt: Date | null;
    archivedAt: Date | null;
    projectId: string | null;
};

function toRow(row: StoredRow): PolarThreadRow {
    return {
        id: row.id,
        // A title named before the markup was cleaned reads without it.
        title: answerText(row.title).trim() || row.title,
        updatedAt: row.updatedAt.toISOString(),
        pinnedAt: row.pinnedAt?.toISOString() ?? null,
        archivedAt: row.archivedAt?.toISOString() ?? null,
        projectId: row.projectId
    };
}

/** What each list reads, by the rule `threadPlace` (shared.ts) sorts rows with:
 *  recents leave out pinned, archived and filed chats; a project's list keeps
 *  its pinned chats. */
export function viewQuery(
    userId: string,
    view: ThreadView,
    projectId?: string
): {
    where: Prisma.PolarThreadWhereInput;
    orderBy: Prisma.PolarThreadOrderByWithRelationInput[];
} {
    switch (view) {
        case "pinned":
            return {
                where: { userId, temporary: false, archivedAt: null, pinnedAt: { not: null } },
                orderBy: [{ pinnedAt: "desc" }, { id: "desc" }]
            };
        case "archived":
            return {
                where: { userId, temporary: false, archivedAt: { not: null } },
                orderBy: [{ archivedAt: "desc" }, { id: "desc" }]
            };
        case "project":
            return {
                where: { userId, temporary: false, archivedAt: null, projectId: projectId ?? "" },
                orderBy: [{ updatedAt: "desc" }, { id: "desc" }]
            };
        default:
            return {
                where: {
                    userId,
                    temporary: false,
                    archivedAt: null,
                    pinnedAt: null,
                    projectId: null
                },
                orderBy: [{ updatedAt: "desc" }, { id: "desc" }]
            };
    }
}

export async function listPolarThreads(
    userId: string,
    cursor?: string,
    view: ThreadView = "recent",
    projectId?: string
): Promise<{ threads: PolarThreadRow[]; more: boolean }> {
    const rows = await prisma.polarThread.findMany({
        ...viewQuery(userId, view, projectId),
        select: ROW_SELECT,
        take: POLAR_THREAD_PAGE + 1,
        ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {})
    });
    return {
        threads: rows.slice(0, POLAR_THREAD_PAGE).map(toRow),
        more: rows.length > POLAR_THREAD_PAGE
    };
}

/** Everything the sidebar opens on, in one round trip: the first page of
 *  recents and of the pinned chats, whether each has another, and the
 *  projects. */
export async function polarSidebar(
    userId: string,
    org?: PolarOrg
): Promise<{
    threads: PolarThreadRow[];
    more: boolean;
    pinned: PolarThreadRow[];
    morePinned: boolean;
    projects: PolarProjectRow[];
}> {
    const scope = polarScope(org);
    const [recent, pinned, projects] = await Promise.all([
        listPolarThreads(userId),
        listPolarThreads(userId, undefined, "pinned"),
        prisma.polarProject.findMany({
            // A shelf that lists nothing still answers in the same shape.
            where: scope ? { ownerId: userId, ...scope } : { id: { in: [] } },
            select: { id: true, name: true, instructions: true, repo: true },
            orderBy: [{ updatedAt: "desc" }, { id: "desc" }]
        })
    ]);
    // Projects somebody shared with this person, after their own: the name and
    // the instructions, nothing filed under them.
    const { grantedSubjects } = await import("@/lib/access/grants");
    const lent = [...(await grantedSubjects(userId, "polar.project")).keys()];
    const shared =
        lent.length === 0
            ? []
            : await prisma.polarProject.findMany({
                  where: { id: { in: lent }, ownerId: { not: userId } },
                  select: { id: true, name: true, instructions: true },
                  orderBy: [{ updatedAt: "desc" }, { id: "desc" }],
                  take: lent.length
              });
    projects.push(...shared.map((project) => ({ ...project, repo: "", shared: true })));
    return {
        threads: recent.threads,
        more: recent.more,
        pinned: pinned.threads,
        morePinned: pinned.more,
        projects
    };
}

/** Longest a search may read for, so a person with a long history waits a
 *  bounded time and the database is not held by one keystroke. */
const SEARCH_TIMEOUT_MS = 5000;

/** Escapes what ILIKE reads as a wildcard, so a search is for the text typed. */
export function likePattern(text: string): string {
    return `%${text.replace(/[\\%_]/g, (char) => `\\${char}`)}%`;
}

/**
 * The signed-in person's conversations whose title or message text holds the
 * words, newest first, archived ones included (that is how an archived chat is
 * found again). `page` counts from 0; `more` says whether another page exists.
 */
export async function searchPolarThreads(
    userId: string,
    text: string,
    page = 0
): Promise<{ results: PolarThreadRow[]; more: boolean }> {
    const pattern = likePattern(text);
    const [, rows] = await prisma.$transaction([
        prisma.$queryRaw(
            Prisma.sql`SELECT set_config('statement_timeout', ${String(SEARCH_TIMEOUT_MS)}, true)`
        ),
        prisma.$queryRaw<StoredRow[]>(Prisma.sql`
            SELECT t."id", t."title", t."updatedAt", t."pinnedAt", t."archivedAt", t."projectId"
            FROM "PolarThread" AS t
            WHERE t."userId" = ${userId}::uuid
              AND t."temporary" = false
              AND (
                t."title" ILIKE ${pattern}
                OR EXISTS (
                  SELECT 1
                  FROM "PolarMessage" AS m,
                       jsonb_array_elements(
                         CASE WHEN jsonb_typeof(m."parts") = 'array' THEN m."parts" ELSE '[]'::jsonb END
                       ) AS part
                  WHERE m."threadId" = t."id"
                    AND part->>'type' = 'text'
                    AND part->>'text' ILIKE ${pattern}
                )
              )
            ORDER BY t."updatedAt" DESC, t."id" DESC
            LIMIT ${POLAR_SEARCH_PAGE + 1}
            OFFSET ${page * POLAR_SEARCH_PAGE}
        `)
    ]);
    return {
        results: rows.slice(0, POLAR_SEARCH_PAGE).map(toRow),
        more: rows.length > POLAR_SEARCH_PAGE
    };
}

export interface PolarStoredMessage extends UIMessage {
    parentId: string | null;
}

export interface PolarThreadView {
    id: string;
    title: string;
    projectId: string | null;
    archivedAt: string | null;
    choice: ModelChoice | null;
    /** The repository a Code task is about; null for a plain chat. */
    code: PolarCodeTask | null;
    /** The custom agent the chat was started with; null for plain Polar. */
    agent: { id: string; name: string } | null;
    queue: QueuedMessage[];
    messages: PolarStoredMessage[];
}

/** Most messages one thread loads: the newest ones. */
const MESSAGE_LIMIT = 500;

export async function getPolarThread(userId: string, id: string): Promise<PolarThreadView | null> {
    const thread = await prisma.polarThread.findFirst({
        where: { id, userId },
        select: {
            id: true,
            title: true,
            projectId: true,
            archivedAt: true,
            choice: true,
            code: true,
            agent: { select: { id: true, name: true } },
            queue: true,
            messages: {
                select: { id: true, parentId: true, role: true, parts: true, metadata: true },
                orderBy: [{ createdAt: "desc" }, { id: "desc" }],
                take: MESSAGE_LIMIT
            }
        }
    });
    if (!thread) return null;
    const queue = queueSchema.safeParse(thread.queue);
    const rows = thread.messages.reverse();
    // A message whose parent is older than the newest MESSAGE_LIMIT starts the
    // part of the tree that was loaded.
    const loaded = new Set(rows.map((row) => row.id));
    return {
        id: thread.id,
        title: answerText(thread.title).trim() || thread.title,
        projectId: thread.projectId,
        archivedAt: thread.archivedAt?.toISOString() ?? null,
        choice: (thread.choice as ModelChoice | null) ?? null,
        code:
            thread.code === null ? null : (polarCodeTaskSchema.safeParse(thread.code).data ?? null),
        agent: thread.agent ?? null,
        queue: queue.success ? queue.data : [],
        messages: rows.map((row) => ({
            id: row.id,
            parentId: row.parentId && loaded.has(row.parentId) ? row.parentId : null,
            role: row.role as UIMessage["role"],
            // An answer saved before its markup was cleaned reads cleaned.
            parts: shownParts(
                row.role,
                (Array.isArray(row.parts) ? row.parts : []) as UIMessage["parts"]
            ),
            metadata: row.metadata ?? undefined
        }))
    };
}

/** A title from the first thing somebody asked: the placeholder until the
 *  model names the thread (`titles.ts`). */
export function titleFrom(text: string): string {
    const line = text.replace(/\s+/g, " ").trim();
    return line.length > 80 ? `${line.slice(0, 79)}...` : line || "New conversation";
}

/** Whether the project is this person's, and on the open shelf when one is given. */
async function ownsProject(userId: string, projectId: string, org?: PolarOrg): Promise<boolean> {
    const scope = polarScope(org);
    if (!scope) return false;
    return (
        (await prisma.polarProject.count({ where: { id: projectId, ownerId: userId, ...scope } })) >
        0
    );
}

/** The thread, made if it is new - filed under `projectId` when that project is
 *  the person's, temporary when asked. Null when the id belongs to somebody
 *  else. An existing thread keeps the kind it was made with: a request cannot
 *  turn a saved chat temporary or the other way round.
 *
 *  `resumed` is a request that carries an earlier answer: its thread existed,
 *  so a missing one was deleted - in another tab, on another device, or by the
 *  temporary sweep - and is not made again from the history the client still
 *  holds. Null then too. */
export async function ensurePolarThread(
    userId: string,
    id: string,
    firstText: string,
    choice: ModelChoice | null,
    projectId: string | null = null,
    temporary = false,
    code: PolarCodeTask | null = null,
    /** The custom agent a new chat starts with, already read as this person's. */
    agentId: string | null = null,
    /** The open workspace's shelf: a new chat is filed only into a project on it. */
    org?: PolarOrg,
    resumed = false
): Promise<{ temporary: boolean; projectId: string | null; created?: boolean } | null> {
    const existing = await prisma.polarThread.findUnique({
        where: { id },
        select: { userId: true, temporary: true, projectId: true }
    });
    if (existing) {
        if (existing.userId !== userId) return null;
        // Null for a turn on a command's own model: the thread keeps its model.
        // A Code task keeps its repository; a turn without one leaves it be.
        if (choice || code) {
            await prisma.polarThread.update({
                where: { id },
                data: {
                    ...(choice
                        ? { choice: withoutKeyOwner(choice) as unknown as Prisma.InputJsonValue }
                        : {}),
                    ...(code ? { code: code as unknown as Prisma.InputJsonValue } : {})
                }
            });
        }
        // The project a chat is in decides which memory notes it sees.
        return { temporary: existing.temporary, projectId: existing.projectId ?? null };
    }
    if (resumed) return null;
    const inProject =
        !temporary && projectId && (await ownsProject(userId, projectId, org)) ? projectId : null;
    await prisma.polarThread.create({
        data: {
            id,
            userId,
            title: titleFrom(firstText),
            titleSource: "placeholder",
            projectId: inProject,
            ...(choice
                ? { choice: withoutKeyOwner(choice) as unknown as Prisma.InputJsonValue }
                : {}),
            ...(code ? { code: code as unknown as Prisma.InputJsonValue } : {}),
            agentId,
            temporary
        }
    });
    return { temporary, projectId: inProject, created: true };
}

/**
 * Writes the messages of a finished turn. A message already stored in this
 * thread is rewritten (an approval changes a tool part in place); a new one is
 * added after the message before it. An id already used in any other thread is
 * left alone: ids come from the browser, and one never reaches another thread.
 * The files the messages carry become this thread's, so they go with it.
 */
export async function savePolarMessages(
    userId: string,
    threadId: string,
    messages: readonly UIMessage[],
    parentOf: (index: number) => string | null
): Promise<void> {
    const owned = await prisma.polarThread.count({ where: { id: threadId, userId } });
    if (!owned) return;
    // Only the rows that hold a failure are read back, to keep it.
    const failed = await prisma.polarMessage.findMany({
        where: {
            threadId,
            id: { in: messages.map((message) => message.id) },
            parts: { array_contains: [{ type: FAILURE_PART }] }
        },
        select: { id: true, parts: true }
    });
    const storedParts = new Map(failed.map((row) => [row.id, row.parts]));
    const partsOf = (message: UIMessage) =>
        keepStoredFailures(
            message.parts,
            storedParts.get(message.id)
        ) as unknown as Prisma.InputJsonValue;
    await prisma.$transaction([
        prisma.polarMessage.createMany({
            data: messages.map((message, index) => ({
                id: message.id,
                threadId,
                parentId: parentOf(index),
                role: message.role,
                parts: partsOf(message),
                metadata: (message.metadata ?? undefined) as Prisma.InputJsonValue | undefined
            })),
            skipDuplicates: true
        }),
        ...messages.map((message) =>
            prisma.polarMessage.updateMany({
                where: { id: message.id, threadId },
                data: {
                    parts: partsOf(message),
                    metadata: (message.metadata ?? undefined) as Prisma.InputJsonValue | undefined
                }
            })
        ),
        prisma.polarThread.update({ where: { id: threadId }, data: { updatedAt: new Date() } })
    ]);
    await linkPolarAttachments(userId, threadId, messages);
}

export async function renamePolarThread(
    userId: string,
    id: string,
    title: string
): Promise<boolean> {
    const { count } = await prisma.polarThread.updateMany({
        where: { id, userId },
        data: { title, titleSource: "user" }
    });
    return count > 0;
}

/** What the menu changes on a conversation: pinned, archived, its project. */
export interface PolarThreadChange {
    pinned?: boolean;
    archived?: boolean;
    /** Null takes it out of its project. */
    projectId?: string | null;
}

/**
 * False when the thread, or the project it is moved to, is not this person's.
 * None of these counts as activity: the chat keeps its place among the recents,
 * so `updatedAt` is written back as it was.
 */
export async function changePolarThread(
    userId: string,
    id: string,
    change: PolarThreadChange,
    org?: PolarOrg
): Promise<boolean> {
    if (change.projectId && !(await ownsProject(userId, change.projectId, org))) return false;
    const current = await prisma.polarThread.findFirst({
        where: { id, userId },
        select: { pinnedAt: true, archivedAt: true, updatedAt: true }
    });
    if (!current) return false;
    const now = new Date();
    const data: Prisma.PolarThreadUncheckedUpdateManyInput = { updatedAt: current.updatedAt };
    if (change.pinned !== undefined) {
        data.pinnedAt = change.pinned ? (current.pinnedAt ?? now) : null;
    }
    if (change.archived !== undefined) {
        data.archivedAt = change.archived ? (current.archivedAt ?? now) : null;
        // An archived chat stops being pinned.
        if (change.archived) data.pinnedAt = null;
    }
    if (change.projectId !== undefined) data.projectId = change.projectId;
    const { count } = await prisma.polarThread.updateMany({ where: { id, userId }, data });
    return count > 0;
}

/** The instructions of the project a thread is filed under, or null. */
export async function polarThreadInstructions(
    userId: string,
    threadId: string
): Promise<string | null> {
    const thread = await prisma.polarThread.findFirst({
        where: { id: threadId, userId },
        select: { projectId: true, project: { select: { instructions: true } } }
    });
    if (!thread) return null;
    // The project's collections are said with its instructions. A read that
    // fails leaves the instructions standing.
    const note = thread.projectId
        ? await import("@/lib/polar/knowledge/service")
              .then(async (knowledge) =>
                  knowledge.attachedNote(await knowledge.attachedKnowledge(userId, [{ projectId: thread.projectId! }]))
              )
              .catch(() => "")
        : "";
    const text = [thread.project?.instructions.trim(), note].filter(Boolean).join("\n\n");
    return text ? text : null;
}

export async function setPolarQueue(
    userId: string,
    id: string,
    queue: QueuedMessage[]
): Promise<boolean> {
    const { count } = await prisma.polarThread.updateMany({
        where: { id, userId },
        data: { queue: queue as unknown as Prisma.InputJsonValue }
    });
    return count > 0;
}

/** Most messages a branch copies: one path, however deep the tree is. */
const BRANCH_MAX = 1000;

/**
 * A new conversation holding the path that ends at `messageId`: that message
 * and every one it follows, back to the start, as ChatGPT's "Branch in new
 * chat" does. The other versions along the way stay behind. The copies get new
 * ids (an id names one place in one thread) and keep the order they were
 * written in. Files are not copied: the branch names the same ones, and
 * deleting either chat leaves them to the one still carrying them.
 *
 * Null when the thread, or the message in it, is not this person's, and for a
 * temporary chat, which is never kept and so is never copied into one that is.
 */
export async function branchPolarThread(
    userId: string,
    threadId: string,
    messageId: string
): Promise<PolarThreadRow | null> {
    const source = await prisma.polarThread.findFirst({
        where: { id: threadId, userId, temporary: false },
        select: {
            title: true,
            titleSource: true,
            choice: true,
            code: true,
            projectId: true,
            branchRootId: true
        }
    });
    if (!source) return null;
    const rows = await prisma.polarMessage.findMany({
        where: { threadId },
        select: { id: true, parentId: true, role: true, parts: true, metadata: true },
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        take: BRANCH_MAX
    });
    const byId = new Map(rows.map((row) => [row.id, row]));
    const path: typeof rows = [];
    let current: string | null = messageId;
    while (current && byId.has(current) && path.length < BRANCH_MAX) {
        const row: (typeof rows)[number] = byId.get(current)!;
        path.unshift(row);
        byId.delete(current);
        current = row.parentId;
    }
    if (path.length === 0) return null;
    const id = randomUUID();
    const ids = path.map(() => randomUUID());
    // One millisecond apart, so the copies read back in the order of the path.
    const start = Date.now() - path.length;
    const thread = await prisma.$transaction(async (tx) => {
        const created = await tx.polarThread.create({
            data: {
                id,
                userId,
                title: source.title,
                // A title still being written belongs to the original thread.
                titleSource:
                    source.titleSource === "generating" ? "placeholder" : source.titleSource,
                projectId: source.projectId,
                branchRootId: source.branchRootId ?? threadId,
                ...(source.choice ? { choice: source.choice as Prisma.InputJsonValue } : {}),
                ...(source.code ? { code: source.code as Prisma.InputJsonValue } : {})
            },
            select: ROW_SELECT
        });
        await tx.polarMessage.createMany({
            data: path.map((row, index) => ({
                id: ids[index]!,
                threadId: id,
                parentId: index === 0 ? null : ids[index - 1]!,
                role: row.role,
                parts: row.parts as Prisma.InputJsonValue,
                metadata: (row.metadata ?? undefined) as Prisma.InputJsonValue | undefined,
                createdAt: new Date(start + index)
            }))
        });
        return created;
    });
    return toRow(thread);
}

export async function deletePolarThread(userId: string, id: string): Promise<boolean> {
    // A file a branch still carries goes on with the branch.
    const files = await keepSharedAttachments(userId, id, await threadAttachments(userId, id));
    const { count } = await prisma.polarThread.deleteMany({ where: { id, userId } });
    if (count > 0) await discardPolarAttachments(files);
    return count > 0;
}

/**
 * Files, takes out of a project, or archives several of the person's chats in
 * one statement. Written in SQL because Prisma's `@updatedAt` would mark every
 * one as just touched, and none of these counts as activity (as with
 * `changePolarThread`). Null when the project is not this person's; otherwise
 * how many chats changed - another person's id is simply not among them.
 */
export async function changePolarThreads(
    userId: string,
    ids: readonly string[],
    change: { kind: "move"; projectId: string | null } | { kind: "archive" },
    org?: PolarOrg
): Promise<number | null> {
    if (ids.length === 0) return 0;
    const list = [...ids];
    if (change.kind === "archive") {
        return prisma.$executeRaw(Prisma.sql`
            UPDATE "PolarThread"
            SET "archivedAt" = COALESCE("archivedAt", NOW()), "pinnedAt" = NULL
            WHERE "userId" = ${userId}::uuid AND "id" = ANY(${list}::uuid[])
        `);
    }
    if (change.projectId && !(await ownsProject(userId, change.projectId, org))) return null;
    return prisma.$executeRaw(Prisma.sql`
        UPDATE "PolarThread"
        SET "projectId" = ${change.projectId}::uuid
        WHERE "userId" = ${userId}::uuid AND "id" = ANY(${list}::uuid[])
    `);
}

/**
 * Deletes several of the person's chats. The ones with no files go in one
 * statement; a chat with files goes through `deletePolarThread`, which hands a
 * file a branch still carries to that branch. The plain ones go first, so a
 * file is never handed to a chat that is about to be deleted with it.
 */
export async function deletePolarThreads(userId: string, ids: readonly string[]): Promise<number> {
    if (ids.length === 0) return 0;
    const filed = await prisma.polarAttachment.findMany({
        where: { userId, threadId: { in: [...ids] } },
        select: { threadId: true },
        distinct: ["threadId"]
    });
    const withFiles = new Set(filed.map((row) => row.threadId).filter((id) => id !== null));
    const plain = ids.filter((id) => !withFiles.has(id));
    let removed = 0;
    if (plain.length > 0) {
        removed += (await prisma.polarThread.deleteMany({ where: { userId, id: { in: plain } } }))
            .count;
    }
    for (const id of withFiles) {
        if (await deletePolarThread(userId, id)) removed += 1;
    }
    return removed;
}

/** Keep a temporary chat as an ordinary one, from now on listed and shareable. Its
 *  placeholder title is the first message, and the next answer can replace it. */
export async function keepPolarThread(userId: string, threadId: string): Promise<boolean> {
    const kept = await prisma.polarThread.updateMany({
        where: { id: threadId, userId, temporary: true },
        data: { temporary: false }
    });
    return kept.count > 0;
}

/** How long a temporary chat outlives its last message when its tab never said
 *  it was done with it. */
export const TEMPORARY_TTL_MS = 24 * 60 * 60 * 1000;
/** Most temporary chats one sweep removes; the next run takes the rest. */
const SWEEP_BATCH = 200;

/** Deletes temporary chats nobody has written to for a day, files and all. */
export async function sweepTemporaryPolarThreads(now = new Date()): Promise<number> {
    const stale = await prisma.polarThread.findMany({
        where: { temporary: true, updatedAt: { lt: new Date(now.getTime() - TEMPORARY_TTL_MS) } },
        select: { id: true, userId: true },
        orderBy: { updatedAt: "asc" },
        take: SWEEP_BATCH
    });
    let removed = 0;
    for (const thread of stale) {
        if (await deletePolarThread(thread.userId, thread.id)) removed += 1;
    }
    return removed;
}
