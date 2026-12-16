/**
 * Stored chat files that more than one row points at.
 *
 * A file the same person sends twice is stored once (`lib/chat/upload-reuse`):
 * the second message, the second conversation and the scheduled copy all point at
 * the path the first one wrote. So a path is no longer owned by the row that
 * created it, and every place that deletes bytes has to ask first whether anybody
 * else still reads them - which is all this module answers. The count is the
 * refcount: the last row to let go is the one whose delete frees the file.
 *
 * Paths are random uuids under the conversation's folder, so a path is compared
 * on its own; the storage it is on is whatever the rows say.
 */

import { prisma } from "@polaris/db";

/** What a delete is itself letting go of, so its own rows do not hold it up. */
export interface LettingGo {
    /** The message whose attachment rows are about to go (bytes are deleted before them). */
    readonly messageId?: string;
}

/**
 * Which of these paths some row other than the one letting go still points at,
 * as the file or as its still.
 *
 * Three indexed lookups however many paths there are, so deleting a message with
 * ten files costs the same as deleting one.
 */
export async function pathsInUse(
    paths: readonly string[],
    except: LettingGo = {}
): Promise<Set<string>> {
    const wanted = [...new Set(paths.filter(Boolean))];
    if (wanted.length === 0) return new Set();

    const [attachments, uploads, scheduled] = await Promise.all([
        prisma.chatAttachment.findMany({
            where: {
                OR: [{ path: { in: wanted } }, { posterPath: { in: wanted } }],
                ...(except.messageId ? { messageId: { not: except.messageId } } : {})
            },
            select: { path: true, posterPath: true }
        }),
        prisma.chatUpload.findMany({ where: { path: { in: wanted } }, select: { path: true } }),
        prisma.chatScheduledFile.findMany({
            where: { OR: [{ path: { in: wanted } }, { posterPath: { in: wanted } }] },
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
    channelIds: readonly string[]
): Promise<Set<string>> {
    if (folders.length === 0) return new Set();
    const under = folders.map((folder) => ({ startsWith: `${folder}/` }));
    const [attachments, uploads, scheduled] = await Promise.all([
        prisma.chatAttachment.findMany({
            where: {
                OR: under.map((path) => ({ path })),
                message: { channelId: { notIn: [...channelIds] } }
            },
            select: { path: true, posterPath: true }
        }),
        prisma.chatUpload.findMany({
            where: { OR: under.map((path) => ({ path })), channelId: { notIn: [...channelIds] } },
            select: { path: true }
        }),
        prisma.chatScheduledFile.findMany({
            where: {
                OR: under.map((path) => ({ path })),
                scheduled: { message: { channelId: { notIn: [...channelIds] } } }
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

/** Whether any row at all points under this folder: the question the housekeeping
 *  sweep asks before it removes a folder of a conversation that no longer exists. */
export async function folderHasReaders(folder: string): Promise<boolean> {
    const under = { startsWith: `${folder}/` };
    const [attachment, upload, scheduled] = await Promise.all([
        prisma.chatAttachment.findFirst({ where: { path: under }, select: { id: true } }),
        prisma.chatUpload.findFirst({ where: { path: under }, select: { id: true } }),
        prisma.chatScheduledFile.findFirst({ where: { path: under }, select: { id: true } })
    ]);
    return Boolean(attachment || upload || scheduled);
}
