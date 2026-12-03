/**
 * What the palette's detail panel says about one Drive file.
 *
 * The listing already gave the name, size and dates; this adds what only the
 * file itself knows - a picture's dimensions and EXIF, the opening lines of a
 * text file - and where the file is. Reading the content is a download, so it
 * is checked as one: somebody who may see a file in a listing but not download
 * it gets the listing's facts and nothing read out of the bytes.
 *
 * Only the head of the file is read: EXIF and the dimensions sit at the start
 * of every format worth asking about, and a 40 MB photo is not opened to show
 * four numbers.
 */

import { z } from "zod";
import { prisma } from "@polaris/db";
import { normalizeRelPath } from "@polaris/core";
import type { StorageDriver } from "@polaris/storage";
import { thumbnailKind } from "@/lib/drive-thumbnail-kind";
import { viewerKind } from "@/app/(app)/drive/viewer/kind";
import { readExif, type ExifSummary } from "@/lib/drive/exif";
import { authorizeDrive, DriveAccessError, DriveLockedError, requireDriveDriver } from "@/lib/drive-authz";

/** Bytes read from the start of a picture for its dimensions and EXIF. */
const IMAGE_HEAD = 1024 * 1024;
/** Bytes read from the start of a text file for its excerpt. */
const TEXT_HEAD = 4096;
/** Lines of a text file the panel shows. */
const TEXT_LINES = 40;

export const fileDetailsInputSchema = z.object({
    connectionId: z.string().trim().min(1).max(200),
    path: z
        .string()
        .max(4096)
        .transform((value, context) => {
            try {
                return normalizeRelPath(value);
            } catch {
                context.addIssue({ code: "custom", message: "invalid path" });
                return z.NEVER;
            }
        })
});

export type FileDetailsInput = z.infer<typeof fileDetailsInputSchema>;

export interface FileDetails {
    readonly name: string;
    readonly path: string;
    readonly kind: "file" | "dir";
    readonly size: string;
    readonly modifiedAt: string;
    readonly createdAt: string;
    readonly mime?: string;
    readonly image?: { readonly width: number; readonly height: number; readonly format: string };
    /** EXIF without the position unless the reader owns the file. */
    readonly exif?: ExifSummary;
    /** The picture carries a position that this reader is not shown. */
    readonly gpsHidden?: boolean;
    /** The first lines of a text file. */
    readonly excerpt?: string;
}

export class FileDetailsRefusal extends Error {}

/** The first `limit` bytes of a file, stopping the stream once they are in. */
export async function readHead(driver: StorageDriver, path: string, limit: number): Promise<Uint8Array> {
    const stream = driver.capabilities.randomRead
        ? await driver.readStream(path, { start: 0, end: limit - 1 })
        : await driver.readStream(path);
    const reader = stream.getReader();
    const parts: Uint8Array[] = [];
    let total = 0;
    try {
        while (total < limit) {
            const { done, value } = await reader.read();
            if (done) break;
            parts.push(value);
            total += value.byteLength;
        }
    } finally {
        await reader.cancel().catch(() => undefined);
    }
    const out = new Uint8Array(Math.min(total, limit));
    let at = 0;
    for (const part of parts) {
        const take = Math.min(part.byteLength, out.byteLength - at);
        out.set(part.subarray(0, take), at);
        at += take;
        if (at >= out.byteLength) break;
    }
    return out;
}

/** The opening lines of a text file, or nothing for a file that is not text. */
export function textExcerpt(head: Uint8Array): string | undefined {
    if (head.includes(0)) return undefined;
    const text = new TextDecoder("utf-8", { fatal: false }).decode(head);
    // A cut in the middle of a multi-byte character decodes to a replacement
    // character at the very end; dropping the last line removes it.
    const lines = text.split(/\r?\n/);
    if (head.byteLength >= TEXT_HEAD && lines.length > 1) lines.pop();
    const excerpt = lines.slice(0, TEXT_LINES).join("\n").trimEnd();
    return excerpt || undefined;
}

/** Whether this reader owns the file: their own drive, or a file they put there. */
async function ownsFile(userId: string, connectionId: string, path: string): Promise<boolean> {
    // Host and container drives are addresses, not rows; nobody owns them as a person.
    if (!/^[0-9a-f-]{36}$/i.test(connectionId)) return false;
    const [connection, meta] = await Promise.all([
        prisma.storageConnection.findUnique({ where: { id: connectionId }, select: { ownerId: true } }),
        prisma.driveItemMeta.findUnique({
            where: { connectionId_path: { connectionId, path } },
            select: { creatorId: true }
        })
    ]);
    return connection?.ownerId === userId || meta?.creatorId === userId;
}

async function mayDownload(userId: string, connectionId: string, path: string): Promise<boolean> {
    try {
        await authorizeDrive(userId, connectionId, path, "download");
        return true;
    } catch (caught) {
        if (caught instanceof DriveAccessError) return false;
        throw caught;
    }
}

async function imageFacts(head: Uint8Array): Promise<{ image: FileDetails["image"]; exif: ExifSummary } | null> {
    try {
        const { default: sharp } = await import("sharp");
        const meta = await sharp(head, { failOn: "none" }).metadata();
        if (!meta.width || !meta.height) return null;
        // Orientations 5-8 are a picture stored on its side.
        const sideways = (meta.orientation ?? 1) >= 5;
        return {
            image: {
                width: sideways ? meta.height : meta.width,
                height: sideways ? meta.width : meta.height,
                format: meta.format ?? "unknown"
            },
            exif: readExif(meta.exif)
        };
    } catch {
        return null;
    }
}

/**
 * Read one file's details.
 *
 * @throws FileDetailsRefusal when the reader may not see it, or it is not there.
 */
export async function fileDetails(userId: string, input: FileDetailsInput): Promise<FileDetails> {
    let driver: StorageDriver;
    try {
        driver = await requireDriveDriver(userId, input.connectionId, input.path, "read");
    } catch (caught) {
        if (caught instanceof DriveAccessError || caught instanceof DriveLockedError)
            throw new FileDetailsRefusal(caught.message);
        throw caught;
    }
    try {
        let stat;
        try {
            stat = await driver.stat(input.path);
        } catch {
            throw new FileDetailsRefusal("not found");
        }
        const kind = stat.kind === "dir" ? "dir" : "file";
        const base: FileDetails = {
            name: stat.name,
            path: input.path,
            kind,
            size: stat.size.toString(),
            modifiedAt: stat.modifiedAt.toISOString(),
            createdAt: (stat.createdAt ?? stat.modifiedAt).toISOString(),
            mime: stat.mime
        };
        if (kind === "dir" || stat.size === 0n) return base;
        if (!(await mayDownload(userId, input.connectionId, input.path))) return base;

        if (thumbnailKind(stat.name) === "image") {
            const facts = await imageFacts(await readHead(driver, input.path, IMAGE_HEAD));
            if (!facts) return base;
            const { gps, ...rest } = facts.exif;
            const owner = gps ? await ownsFile(userId, input.connectionId, input.path) : false;
            return {
                ...base,
                image: facts.image,
                exif: owner ? facts.exif : rest,
                gpsHidden: Boolean(gps) && !owner
            };
        }
        const viewer = viewerKind(stat.name);
        if (viewer === "text" || viewer === "code" || viewer === "markdown") {
            return { ...base, excerpt: textExcerpt(await readHead(driver, input.path, TEXT_HEAD)) };
        }
        return base;
    } finally {
        await driver.dispose();
    }
}
