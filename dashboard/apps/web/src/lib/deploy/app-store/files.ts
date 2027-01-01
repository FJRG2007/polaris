/**
 * The files an environment's apps keep by name.
 *
 * The bytes go where Polaris keeps uploads, each under a name of its own, and the
 * row is what gives them the name the app uses. So a file is replaced whole or not
 * at all, whoever is reading the old one reads it to its end, and only later are
 * its bytes removed (`sweepReleased`).
 */

import { randomUUID } from "node:crypto";
import { Prisma, prisma } from "@polaris/db";
import { typeOfFile } from "@/lib/mime";
import { StoreRefusal } from "./refusal";
import type { StoredFile } from "./schema";
import { linkSignature, shortId } from "./keys";
import { pipeThenDispose } from "@/lib/drive-stream";
import type { ByteRange } from "@/lib/http-range";
import { chatTarget, removeStoredFiles } from "@/lib/chat/attachments";
import { driverForTarget, isUnreachable, LOCAL_TARGET, StorageRefused, streamFile } from "@/lib/storage-target";

/** Under POLARIS_DATA_DIR, when the bytes stay on this server. */
export const LOCAL_FOLDER = "app-files";
/** Inside whichever storage, legible from a file browser. */
const ROOT = "polaris/app-files";
/** How long bytes nobody can ask for any more are kept: a download under way ends. */
const RELEASE_AFTER_MS = 60 * 60_000;
const LAST = "\u{10ffff}";

export type FileRow = Prisma.AppStoreFileGetPayload<object>;

const addressOf = (environmentId: string, name: string) =>
    `/api/app-files/${shortId(environmentId)}/${name.split("/").map(encodeURIComponent).join("/")}`;

export function view(row: FileRow, baseUrl: string): StoredFile {
    return {
        path: row.name,
        size: Number(row.size),
        contentType: row.contentType,
        public: row.public,
        url: row.public && row.environmentId ? baseUrl + addressOf(row.environmentId, row.name) : null,
        uploadedAt: row.createdAt.toISOString()
    };
}

export function temporaryLink(environmentId: string, name: string, seconds: number, baseUrl: string) {
    const expiresAt = Math.ceil(Date.now() / 1000) + seconds;
    const query = new URLSearchParams({ e: String(expiresAt), s: linkSignature(environmentId, name, expiresAt) });
    return {
        url: `${baseUrl}${addressOf(environmentId, name)}?${query.toString()}`,
        expiresAt: new Date(expiresAt * 1000).toISOString()
    };
}

export const findFile = (environmentId: string, name: string): Promise<FileRow | null> =>
    prisma.appStoreFile.findUnique({ where: { environmentId_name: { environmentId, name } } });

export async function fileNamed(environmentId: string, name: string): Promise<FileRow> {
    const row = await findFile(environmentId, name);
    if (!row) throw new StoreRefusal(404, `There is no file at ${name}.`);
    return row;
}

export async function listFiles(
    environmentId: string,
    ask: { prefix: string; after?: string; limit: number }
): Promise<{ rows: FileRow[]; next: string | null }> {
    const rows = await prisma.appStoreFile.findMany({
        where: {
            environmentId,
            AND: [
                { name: { gte: ask.prefix, lte: ask.prefix + LAST } },
                ...(ask.after ? [{ name: { gt: ask.after } }] : [])
            ]
        },
        orderBy: { name: "asc" },
        take: ask.limit + 1
    });
    const shown = rows.slice(0, ask.limit);
    return { rows: shown, next: rows.length > ask.limit ? shown.at(-1)!.name : null };
}

/** Let go of a name. The bytes are the sweep's. */
const release = (db: Prisma.TransactionClient, environmentId: string, name: string) =>
    db.appStoreFile.updateMany({
        where: { environmentId, name },
        data: { environmentId: null, releasedAt: new Date() }
    });

const taken = (error: unknown) =>
    error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002";

export async function saveFile(
    environmentId: string,
    name: string,
    file: { body: ReadableStream<Uint8Array>; contentType: string | null; size: number | null; public: boolean | null }
): Promise<FileRow> {
    const contentType = typeOfFile(file.contentType, name).slice(0, 200);
    const folder = `${ROOT}/${environmentId}`;
    const path = `${folder}/${randomUUID()}`;
    let landed: { targetId: string; size: number };
    try {
        landed = await streamFile({
            target: await chatTarget(),
            localFolder: LOCAL_FOLDER,
            folder,
            path,
            body: file.body,
            mime: contentType,
            what: "file",
            ...(file.size === null ? {} : { declared: file.size })
        });
    } catch (error) {
        if (!(error instanceof StorageRefused)) throw error;
        console.error("polaris: an app's file could not be stored:", error);
        throw new StoreRefusal(503, "The file could not be stored right now. Try again.");
    }
    const connectionId = landed.targetId === LOCAL_TARGET ? null : landed.targetId;
    const drop = () => removeStoredFiles([{ connectionId, path }], LOCAL_FOLDER).catch(() => undefined);
    // A connection cut half way looks like the end of the file from here.
    if (file.size !== null && landed.size !== file.size) {
        await drop();
        throw new StoreRefusal(400, "The file did not arrive whole. Send it again.");
    }
    for (let attempt = 0; ; attempt++) {
        try {
            return await prisma.$transaction(async (db) => {
                const before = await db.appStoreFile.findUnique({
                    where: { environmentId_name: { environmentId, name } },
                    select: { public: true }
                });
                if (before) await release(db, environmentId, name);
                return db.appStoreFile.create({
                    data: {
                        environmentId,
                        name,
                        path,
                        connectionId,
                        contentType,
                        size: BigInt(landed.size),
                        public: file.public ?? before?.public ?? false
                    }
                });
            });
        } catch (error) {
            // Somebody else put the same name there meanwhile: theirs is replaced.
            if (taken(error) && attempt < 5) continue;
            await drop();
            throw error;
        }
    }
}

export async function removeFile(environmentId: string, name: string): Promise<boolean> {
    return (await release(prisma, environmentId, name)).count > 0;
}

export async function setPublic(environmentId: string, name: string, isPublic: boolean): Promise<FileRow> {
    await prisma.appStoreFile.updateMany({ where: { environmentId, name }, data: { public: isPublic } });
    return fileNamed(environmentId, name);
}

/** The bytes, letting go of the storage once they are read or the reader leaves. */
export async function openFile(row: FileRow, range?: ByteRange): Promise<ReadableStream<Uint8Array>> {
    const driver = await driverForTarget(row.connectionId ?? LOCAL_TARGET, LOCAL_FOLDER);
    try {
        const stream = await driver.readStream(
            row.path,
            range && { start: range.from, end: range.to }
        );
        return pipeThenDispose(stream, driver);
    } catch (error) {
        await driver.dispose().catch(() => undefined);
        console.error("polaris: an app's file could not be read:", error);
        throw new StoreRefusal(503, "The file's storage did not answer. Try again.");
    }
}

export async function copyFile(environmentId: string, from: string, to: string): Promise<FileRow> {
    const row = await fileNamed(environmentId, from);
    return saveFile(environmentId, to, {
        body: await openFile(row),
        contentType: row.contentType,
        size: Number(row.size),
        public: null
    });
}

/** Remove the bytes of what was replaced, removed, or went with its environment. */
export async function sweepReleased(): Promise<number> {
    const before = new Date(Date.now() - RELEASE_AFTER_MS);
    const rows = await prisma.appStoreFile.findMany({
        where: { environmentId: null, OR: [{ releasedAt: null }, { releasedAt: { lt: before } }] },
        select: { id: true, connectionId: true, path: true },
        orderBy: { id: "asc" },
        take: 1000
    });
    if (rows.length === 0) return 0;
    const gone: string[] = [];
    for (const target of new Set(rows.map((row) => row.connectionId ?? LOCAL_TARGET))) {
        const driver = await driverForTarget(target, LOCAL_FOLDER).catch(() => null);
        // A storage that is away keeps its rows, and is asked again next time.
        if (!driver) continue;
        try {
            for (const row of rows) {
                if ((row.connectionId ?? LOCAL_TARGET) !== target) continue;
                const failed = await driver.delete(row.path).then(() => null, (error: unknown) => error ?? true);
                if (isUnreachable(failed)) break;
                gone.push(row.id);
            }
        } finally {
            await driver.dispose().catch(() => undefined);
        }
    }
    const { count } = await prisma.appStoreFile.deleteMany({ where: { id: { in: gone } } });
    return count;
}
