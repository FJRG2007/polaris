/**
 * A file on its way into a conversation, before there is a message to put it on.
 *
 * Sending a file used to be one request: the message and its bytes together,
 * which meant the whole file was held in this process's memory while it was read
 * out of the form. That is the reason the per-file limit could not be raised past
 * a hundred megabytes - not a policy about what a conversation is for, but what
 * one request could be allowed to cost the server. An instance with a NAS behind
 * it could hold the file perfectly well; the dashboard in front of it could not.
 *
 * So a file goes to the storage first, streamed, under a request of its own, and
 * the message that follows names what was written. Nothing is held: the bytes go
 * from the socket to the storage driver, and what this module keeps is a row
 * saying where they landed.
 *
 * Four things follow, and they are the whole of what is here:
 *
 * - **What was written is not what the sender said.** The path is Polaris's own,
 *   the size is what the storage measured, and the type is only ever what the
 *   route that serves it is allowed to declare. A client that names its own file
 *   size is a client that can understate one.
 * - **A staged file belongs to one person and one conversation.** It is claimed
 *   by the message that carries it, once, and a claim that does not match both is
 *   refused - otherwise an id is a way to put somebody else's upload on your own
 *   message.
 * - **Nobody has to finish sending.** Somebody who drops a file in and closes the
 *   tab leaves bytes nothing points at, so an upload nobody claimed is swept, and
 *   taking a file back off in the composer deletes it there and then.
 * - **The same bytes sent twice are stored once.** `reuseUpload` stages a new
 *   row over the path an earlier upload or attachment of this same person's
 *   already wrote, under the lock every delete of that path takes
 *   (`lib/chat/shared-files.ts`), so a copy already being freed is never handed
 *   out and one still handed out is never freed.
 */

import { createHash } from "node:crypto";
import { prisma } from "@polaris/db";
import { typeOfFile } from "@/lib/mime";
import { chatTarget, type StoredAttachment } from "./attachments";
import { driverForTarget, LOCAL_TARGET, streamFile } from "@/lib/storage-target";
import { holdingPaths, releaseUnused } from "./shared-files";

/** Under POLARIS_DATA_DIR, when the storage is this server. The same folder the
 *  finished attachments use: a staged file is already where it will stay, and
 *  claiming it moves no bytes. */
const LOCAL_FOLDER = "chat";

/** Inside whichever storage. The same root a sent file lives under, and under the
 *  conversation's own folder, so deleting a conversation takes its half-finished
 *  uploads with it. */
const ATTACHMENT_ROOT = "polaris/chat";

/**
 * How long a file nobody sent is kept.
 *
 * Long enough to survive what actually happens to a half-written message - a
 * closed laptop, a reload, a browser that dropped the connection and was opened
 * again an hour later - and short enough that an abandoned upload is not paying
 * for disk next week.
 */
export const UPLOAD_TTL_MS = 12 * 60 * 60 * 1000;

/** A staged file, as the composer needs it back. */
export interface StagedUpload {
    readonly id: string;
    readonly name: string;
    readonly size: number;
    readonly contentType: string;
}

/**
 * An upload that cannot become an attachment.
 *
 * Its own error because the sentence matters: a message that names an upload
 * nobody staged is not a storage failure and not an internal one, and whoever
 * pressed send has a file still in front of them.
 */
export class UploadRefused extends Error {
    constructor(message: string) {
        super(message);
        this.name = "UploadRefused";
    }
}

/** An id from a request is a uuid or it is nothing: refused outright rather than
 *  scrubbed into a path, because a scrubbed id is a folder somebody else's
 *  conversation also scrubs to. */
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** What the sender called it, reduced to something a row can hold and a reader
 *  can see. Never used as a path. */
function readableName(name: string): string {
    return (
        name
            .replace(/[\r\n\t]/g, " ")
            .slice(0, 200)
            .trim() || "file"
    );
}

/**
 * Write one file to the storage and record where it went.
 *
 * The body is a stream and is never collected: what bounds it is the cap the
 * caller wrapped it in - see `cappedStream` - and the request itself.
 */
/** What a sealed upload is stored as: its real name and type are inside the seal. */
export const SEALED_NAME = "file";
export const SEALED_TYPE = "application/octet-stream";

export async function stageUpload(input: {
    readonly userId: string;
    readonly channelId: string;
    readonly name: string;
    readonly contentType: string;
    readonly spoiler: boolean;
    /** Sealed in the sender's browser: an opaque blob, stored as "file" with no type or cover of its own (they travel in the seal). */
    readonly sealed?: boolean;
    readonly body: ReadableStream<Uint8Array>;
    /** What the sender said it weighs. Passed to the storage for the drivers that
     *  need a length before the first chunk; never recorded. */
    readonly declared?: number;
}): Promise<StagedUpload> {
    const folder = `${ATTACHMENT_ROOT}/${safeSegment(input.channelId)}`;
    const path = `${folder}/${crypto.randomUUID()}`;
    // What the browser said, or the name when it said nothing: a phone gallery
    // pick often has no type, and the upload then carries none either.
    const contentType = input.sealed ? SEALED_TYPE : typeOfFile(input.contentType, input.name);

    // Measured while it is written, so the hash on the row is what the storage
    // received and never what the sender said it was.
    const hash = createHash("sha256");
    const measured = input.body.pipeThrough(
        new TransformStream<Uint8Array, Uint8Array>({
            transform(chunk, controller) {
                hash.update(chunk);
                controller.enqueue(chunk);
            }
        })
    );

    const placed = await streamFile({
        target: await chatTarget(),
        localFolder: LOCAL_FOLDER,
        folder,
        path,
        body: measured,
        mime: contentType,
        declared: input.declared,
        what: "file"
    });

    const row = await prisma.chatUpload.create({
        data: {
            userId: input.userId,
            channelId: input.channelId,
            name: input.sealed ? SEALED_NAME : readableName(input.name),
            contentType,
            size: BigInt(placed.size),
            connectionId: placed.targetId === LOCAL_TARGET ? null : placed.targetId,
            path,
            spoiler: input.sealed ? false : input.spoiler,
            sealed: input.sealed === true,
            // A sealed blob is never offered for reuse: it is encrypted per
            // conversation, and a hash of it would link two of them.
            sha256: input.sealed ? null : hash.digest("hex")
        },
        select: { id: true, name: true, size: true, contentType: true }
    });

    return {
        id: row.id,
        name: row.name,
        size: Number(row.size),
        contentType: row.contentType
    };
}

/**
 * Turn staged files into the attachments a message carries, in the order asked
 * for.
 *
 * The rows go: what they described is now the message's, and a second send naming
 * the same upload has nothing to claim. The bytes are left exactly where they
 * are, which is the point of staging them there.
 *
 * Refuses the whole list rather than quietly sending some of it. A message that
 * arrived with three of its four files, and nothing said about the fourth, is
 * worse than a message that did not send: the sender reads the three and believes
 * the fourth went.
 */
export async function claimUploads(
    userId: string,
    channelId: string,
    ids: readonly string[],
    extra?: readonly (SoundAndStill | undefined)[],
    /** Claim sealed uploads (for a sealed message) rather than plain ones; never a mix. */
    sealed = false
): Promise<StoredAttachment[]> {
    if (ids.length === 0) return [];
    for (const id of ids) {
        if (!UUID.test(id)) throw new UploadRefused("One of those files is no longer here");
    }
    const rows = await prisma.chatUpload.findMany({
        where: { id: { in: [...ids] }, userId, channelId, sealed }
    });
    if (rows.length !== new Set(ids).size) {
        // Either it was never staged here, it belongs to somebody else, it was
        // staged into another conversation, or the sweep has already taken it.
        throw new UploadRefused("One of those files is no longer here");
    }
    const found = new Map(rows.map((row) => [row.id, row]));

    await prisma.chatUpload.deleteMany({ where: { id: { in: rows.map((row) => row.id) } } });

    return ids.map((id, at) => {
        const row = found.get(id)!;
        const beside = extra?.[at];
        // A sealed file keeps its upload's id, which is what its message names inside the seal.
        if (sealed)
            return {
                id: row.id,
                sealed: true,
                name: row.name,
                size: Number(row.size),
                contentType: row.contentType,
                connectionId: row.connectionId,
                path: row.path,
                posterPath: null,
                posterConnectionId: null,
                borrowed: false,
                spoiler: false,
                durationMs: null,
                waveform: null
            };
        return {
            name: row.name,
            size: Number(row.size),
            contentType: row.contentType,
            connectionId: row.connectionId,
            path: row.path,
            posterPath: beside?.posterPath ?? null,
            posterConnectionId: beside?.posterConnectionId ?? null,
            borrowed: false,
            spoiler: row.spoiler,
            durationMs: beside?.durationMs ?? null,
            waveform: beside?.waveform ?? null,
            sha256: row.sha256
        };
    });
}

/** What the message request knows about a staged file that the upload itself did
 *  not: how long it plays for, what the sound looks like, and the still the
 *  browser took from it. All of them ride the message because all of them are
 *  small, and none of them is worth a second upload. */
export interface SoundAndStill {
    readonly durationMs?: number | null;
    readonly waveform?: string | null;
    readonly posterPath?: string | null;
    readonly posterConnectionId?: string | null;
}

/**
 * Take a staged file back off, bytes and all.
 *
 * What the X beside a file in the composer does. Without it, changing your mind
 * leaves the upload for the sweep, and somebody who picked the wrong file has
 * paid for it twice - once to send and once to store for half a day.
 */
export async function discardUpload(userId: string, id: string): Promise<boolean> {
    if (!UUID.test(id)) return false;
    const row = await prisma.chatUpload.findFirst({ where: { id, userId } });
    if (!row) return false;
    await prisma.chatUpload.delete({ where: { id: row.id } });
    await removeBytes(row.connectionId, row.path);
    return true;
}

/** SHA-256 as the client sends it and the rows keep it: 64 lowercase hex digits. */
export const SHA256_HEX = /^[0-9a-f]{64}$/;

/**
 * Stage a file the sender already sent once, without its bytes.
 *
 * The composer hashes the file in the browser and asks here first. The answer is
 * yes only for a file this same person already sent as plain bytes of their own:
 * a hash alone never reaches anybody else's file, so knowing one is not a way to
 * claim a stranger's upload (the leak that content-addressed storage with a global
 * lookup has - confirming that somebody holds a file, then handing it over).
 * Nothing about the answer is news to the asker: it is a file they sent.
 *
 * The new row points at the stored path of the first; nothing is copied. A source
 * whose bytes are no longer on the storage answers no, and the composer uploads.
 *
 * @returns the staged file, or null when there is nothing of theirs to point at.
 */
export async function reuseUpload(input: {
    readonly userId: string;
    readonly channelId: string;
    readonly sha256: string;
    readonly name: string;
    readonly contentType: string;
    readonly spoiler: boolean;
    /** The ceiling for this conversation, in bytes. */
    readonly biggest: number;
}): Promise<StagedUpload | null> {
    if (!SHA256_HEX.test(input.sha256)) return null;
    safeSegment(input.channelId);

    const common = { sha256: input.sha256, sealed: false };
    const staged = await prisma.chatUpload.findFirst({
        where: { ...common, userId: input.userId },
        orderBy: { createdAt: "desc" },
        select: { connectionId: true, path: true, size: true }
    });
    const source =
        staged ??
        (await prisma.chatAttachment.findFirst({
            where: {
                ...common,
                viewOnce: false,
                borrowed: false,
                path: { not: "view-once-spent" },
                message: { authorId: input.userId, deletedAt: null }
            },
            orderBy: { createdAt: "desc" },
            select: { connectionId: true, path: true, size: true }
        }));
    if (!source || Number(source.size) > input.biggest) return null;

    const contentType = typeOfFile(input.contentType, input.name);
    // The reference first, under the lock every delete of this path takes, and
    // the proof the bytes are still there second: a delete racing this one
    // either finds the reference and keeps the file, or has already taken the
    // bytes and the check below answers no.
    const folder = source.path.slice(0, Math.max(source.path.lastIndexOf("/"), 0));
    const row = await holdingPaths([source.path, folder], (tx) =>
        tx.chatUpload.create({
            data: {
                userId: input.userId,
                channelId: input.channelId,
                name: readableName(input.name),
                contentType,
                size: source.size,
                connectionId: source.connectionId,
                path: source.path,
                spoiler: input.spoiler,
                sealed: false,
                sha256: input.sha256
            },
            select: { id: true, name: true, size: true, contentType: true }
        })
    ).catch((error: unknown) => {
        console.error("chat: a stored file could not be pointed at again:", error);
        return null;
    });
    if (!row) return null;

    const driver = await driverForTarget(source.connectionId ?? LOCAL_TARGET, LOCAL_FOLDER).catch(
        () => null
    );
    let present = false;
    if (driver) {
        try {
            present = (await driver.stat(source.path).catch(() => null)) !== null;
        } finally {
            await driver.dispose().catch(() => undefined);
        }
    }
    if (!present) {
        await prisma.chatUpload.delete({ where: { id: row.id } }).catch(() => undefined);
        return null;
    }
    return { id: row.id, name: row.name, size: Number(row.size), contentType: row.contentType };
}

/**
 * Sweep the files nobody sent.
 *
 * Rows first, bytes second: a row without its file draws a message nobody can
 * open, and bytes without a row are invisible to everything - so the harmless
 * order is the one that can only leak disk, and the sweep runs again tomorrow.
 */
export async function sweepUploads(
    olderThanMs: number = UPLOAD_TTL_MS
): Promise<{ swept: number }> {
    const before = new Date(Date.now() - olderThanMs);
    const stale = await prisma.chatUpload.findMany({
        where: { createdAt: { lt: before } },
        select: { id: true, connectionId: true, path: true }
    });
    if (stale.length === 0) return { swept: 0 };

    await prisma.chatUpload.deleteMany({ where: { id: { in: stale.map((row) => row.id) } } });
    for (const row of stale) await removeBytes(row.connectionId, row.path);
    return { swept: stale.length };
}

/** One staged file's bytes, best effort: it is already unreferenced, and a
 *  storage that is not answering right now is not a reason to keep the row. */
async function removeBytes(connectionId: string | null, path: string): Promise<void> {
    // Sent from another message too: the last reader frees it, not this one.
    await releaseUnused([path], {}, async () => {
        const driver = await driverForTarget(connectionId ?? LOCAL_TARGET, LOCAL_FOLDER).catch(
            () => null
        );
        if (!driver) return;
        try {
            await driver.delete(path);
        } catch {
            // Already gone, or unreachable. Either way there is nothing further here.
        } finally {
            await driver.dispose().catch(() => undefined);
        }
    }).catch((error: unknown) => console.error("chat: a staged file could not be removed:", error));
}

/**
 * The conversation's folder, spelled exactly as a sent file spells it.
 *
 * The same `polaris/chat/<channel>` an attachment lands in, deliberately: a
 * staged file is already where it will live once it is claimed, so claiming it
 * moves no bytes - and deleting a conversation, which removes that folder whole,
 * takes its half-finished uploads with it instead of leaving them for the sweep.
 */
function safeSegment(channelId: string): string {
    if (!UUID.test(channelId)) throw new UploadRefused("That conversation is not one of ours");
    return channelId.replace(/[^a-zA-Z0-9._-]/g, "_").slice(0, 64);
}
