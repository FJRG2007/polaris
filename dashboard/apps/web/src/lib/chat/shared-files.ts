/**
 * Stored chat files that more than one row points at.
 *
 * A file the same person sends twice is stored once (`reuseUpload` in
 * `lib/chat/uploads`): the second message, the second conversation and the
 * scheduled copy all point at the path the first one wrote. So a path is no longer
 * owned by the row that created it, and every place that deletes bytes has to ask
 * first whether anybody else still reads them - which is all this module answers.
 * The count is the refcount: the last row to let go is the one whose delete frees
 * the file.
 *
 * Asking and deleting happen under a lock on the path (`releaseUnused`), and a new
 * reference is only added under the same lock (`holdingPaths`), so a file is never
 * deleted between somebody finding it unused and somebody pointing at it.
 *
 * Paths are random uuids under the conversation's folder, so a path is compared
 * on its own; the storage it is on is whatever the rows say.
 */

import { prisma, type Prisma } from "@polaris/db";

/** Where every conversation's folder lives; the only place a reused file can be. */
const CHAT_ROOT = "polaris/chat";

/** Long enough for a NAS to delete a conversation's folder while the lock is held. */
const LOCK_TIMEOUT_MS = 10 * 60 * 1000;

/** What a delete is itself letting go of, so its own rows do not hold it up. */
export interface LettingGo {
    /** The message whose attachment rows are about to go (bytes are deleted before them). */
    readonly messageId?: string;
    /** Attachment rows about to stop pointing at their file. */
    readonly attachmentIds?: readonly string[];
    /** Conversations whose every row is about to go with them. */
    readonly channelIds?: readonly string[];
}

/** A stored file, wherever it is. */
export interface StoredPath {
    readonly connectionId: string | null;
    readonly path: string;
}

/**
 * Run `run` holding a lock on each of these paths (or folders), released when it
 * is done.
 *
 * Taken in one statement and in hash order, so two callers locking overlapping
 * sets cannot deadlock. If the work outlives the transaction's timeout, what was
 * started is still awaited: the bytes are already going, and failing the caller
 * for a lock that ran out would only leave rows pointing at them.
 */
export async function holdingPaths<T>(
    keys: readonly string[],
    run: (client: Prisma.TransactionClient) => Promise<T>
): Promise<T> {
    const held = [...new Set(keys.filter(Boolean))].map((key) => `polaris.chat.file:${key}`);
    let work: Promise<T> | undefined;
    try {
        return await prisma.$transaction(
            async (tx) => {
                if (held.length > 0) {
                    await tx.$executeRaw`SELECT pg_advisory_xact_lock(h) FROM (SELECT DISTINCT hashtext(k) AS h FROM unnest(${held}::text[]) AS k) AS keys ORDER BY h`;
                }
                work = run(tx);
                return await work;
            },
            { maxWait: 30_000, timeout: LOCK_TIMEOUT_MS }
        );
    } catch (error) {
        if (!work) throw error;
        const result = await work;
        console.error("chat: a stored file outlasted the lock that guarded it:", error);
        return result;
    }
}

/**
 * Hand `free` the paths nobody but the caller still reads, with every one of them
 * locked until it returns: a reference added meanwhile waits, and then finds the
 * bytes gone instead of pointing at them as they disappear.
 */
export async function releaseUnused(
    paths: readonly string[],
    except: LettingGo,
    free: (unused: readonly string[]) => Promise<void>
): Promise<void> {
    const wanted = [...new Set(paths.filter(Boolean))];
    if (wanted.length === 0) return;
    await holdingPaths(wanted, async (tx) => {
        const used = await pathsInUse(wanted, except, tx);
        const unused = wanted.filter((path) => !used.has(path));
        if (unused.length > 0) await free(unused);
    });
}

/**
 * Which of these paths some row other than the ones letting go still points at,
 * as the file or as its still.
 *
 * Three queries however many paths there are, each on indexed columns, so
 * deleting a message with ten files costs the same as deleting one.
 */
export async function pathsInUse(
    paths: readonly string[],
    except: LettingGo = {},
    client: Prisma.TransactionClient = prisma
): Promise<Set<string>> {
    const wanted = [...new Set(paths.filter(Boolean))];
    if (wanted.length === 0) return new Set();

    const channels = except.channelIds?.length ? [...except.channelIds] : null;
    const others: Prisma.ChatAttachmentWhereInput[] = [];
    if (except.messageId) others.push({ messageId: { not: except.messageId } });
    if (except.attachmentIds?.length) others.push({ id: { notIn: [...except.attachmentIds] } });
    if (channels) others.push({ message: { channelId: { notIn: channels } } });

    const [attachments, uploads, scheduled] = await Promise.all([
        client.chatAttachment.findMany({
            where: {
                OR: [{ path: { in: wanted } }, { posterPath: { in: wanted } }],
                ...(others.length > 0 ? { AND: others } : {})
            },
            select: { path: true, posterPath: true }
        }),
        client.chatUpload.findMany({
            where: {
                path: { in: wanted },
                ...(channels ? { channelId: { notIn: channels } } : {})
            },
            select: { path: true }
        }),
        client.chatScheduledFile.findMany({
            where: {
                OR: [{ path: { in: wanted } }, { posterPath: { in: wanted } }],
                ...(channels ? { scheduled: { channelId: { notIn: channels } } } : {})
            },
            select: { path: true, posterPath: true }
        })
    ]);

    const used = new Set<string>();
    for (const row of [...attachments, ...scheduled]) {
        used.add(row.path);
        if (row.posterPath) used.add(row.posterPath);
    }
    for (const row of uploads) used.add(row.path);
    return used;
}

/**
 * The paths under a conversation's folder that a row in some other conversation
 * still points at.
 *
 * Deleting a conversation removes its folder whole, and a file another
 * conversation was sent from sits in that folder: those are the ones to keep.
 */
export async function keptOutsideChannels(
    folders: readonly string[],
    channelIds: readonly string[],
    client: Prisma.TransactionClient = prisma
): Promise<Set<string>> {
    if (folders.length === 0) return new Set();
    const under = folders.map((folder) => ({ startsWith: `${folder}/` }));
    const [attachments, uploads, scheduled] = await Promise.all([
        client.chatAttachment.findMany({
            where: {
                OR: under.flatMap((prefix) => [{ path: prefix }, { posterPath: prefix }]),
                message: { channelId: { notIn: [...channelIds] } }
            },
            select: { path: true, posterPath: true }
        }),
        client.chatUpload.findMany({
            where: { OR: under.map((path) => ({ path })), channelId: { notIn: [...channelIds] } },
            select: { path: true }
        }),
        client.chatScheduledFile.findMany({
            where: {
                OR: under.flatMap((prefix) => [{ path: prefix }, { posterPath: prefix }]),
                scheduled: { channelId: { notIn: [...channelIds] } }
            },
            select: { path: true, posterPath: true }
        })
    ]);
    const kept = new Set<string>();
    for (const row of [...attachments, ...scheduled]) {
        kept.add(row.path);
        if (row.posterPath) kept.add(row.posterPath);
    }
    for (const row of uploads) kept.add(row.path);
    return kept;
}

/**
 * The files these conversations' rows point at in some other conversation's
 * folder: the ones they were sent from. Deleting a conversation removes its own
 * folder, and these are what it would otherwise leave behind for good once the
 * conversation they were first sent in lets go of them too.
 *
 * Borrowed files are never among them: those are somebody's own, not ours.
 */
export async function referencedOutside(
    folders: readonly string[],
    channelIds: readonly string[]
): Promise<StoredPath[]> {
    if (channelIds.length === 0) return [];
    const own = folders.map((folder) => `${folder}/`);
    const outside = (path: string | null): path is string =>
        path !== null &&
        path.startsWith(`${CHAT_ROOT}/`) &&
        !own.some((prefix) => path.startsWith(prefix));
    function elsewhere<K extends "path" | "posterPath">(column: K) {
        const on = (startsWith: string) =>
            ({ [column]: { startsWith } }) as Record<K, { startsWith: string }>;
        return { AND: [on(`${CHAT_ROOT}/`), ...own.map((prefix) => ({ NOT: on(prefix) }))] };
    }
    const channels = [...channelIds];
    const [attachments, uploads, scheduled] = await Promise.all([
        prisma.chatAttachment.findMany({
            where: {
                message: { channelId: { in: channels } },
                borrowed: false,
                OR: [elsewhere("path"), elsewhere("posterPath")]
            },
            select: { connectionId: true, path: true, posterPath: true, posterConnectionId: true }
        }),
        prisma.chatUpload.findMany({
            where: { channelId: { in: channels }, ...elsewhere("path") },
            select: { connectionId: true, path: true }
        }),
        prisma.chatScheduledFile.findMany({
            where: {
                scheduled: { channelId: { in: channels } },
                borrowed: false,
                OR: [elsewhere("path"), elsewhere("posterPath")]
            },
            select: { connectionId: true, path: true, posterPath: true, posterConnectionId: true }
        })
    ]);

    const found = new Map<string, StoredPath>();
    for (const row of [...attachments, ...scheduled]) {
        if (outside(row.path))
            found.set(row.path, { connectionId: row.connectionId, path: row.path });
        if (outside(row.posterPath)) {
            found.set(row.posterPath, {
                connectionId: row.posterConnectionId,
                path: row.posterPath
            });
        }
    }
    for (const row of uploads) {
        if (outside(row.path))
            found.set(row.path, { connectionId: row.connectionId, path: row.path });
    }
    return [...found.values()];
}

/** Whether any row at all points under this folder: the question the housekeeping
 *  sweep asks before it removes a folder of a conversation that no longer exists. */
export async function folderHasReaders(folder: string): Promise<boolean> {
    const under = { startsWith: `${folder}/` };
    const [attachment, upload, scheduled] = await Promise.all([
        prisma.chatAttachment.findFirst({
            where: { OR: [{ path: under }, { posterPath: under }] },
            select: { id: true }
        }),
        prisma.chatUpload.findFirst({ where: { path: under }, select: { id: true } }),
        prisma.chatScheduledFile.findFirst({
            where: { OR: [{ path: under }, { posterPath: under }] },
            select: { id: true }
        })
    ]);
    return Boolean(attachment || upload || scheduled);
}
