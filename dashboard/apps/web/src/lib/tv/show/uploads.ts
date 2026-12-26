/**
 * A file sent from a phone or computer to be shown on a TV.
 *
 * It is written to this server's own disk, never to somebody's storage: it is
 * not a file they are keeping, and it goes the moment its show ends. A restart
 * forgets the shows, so anything left behind is removed by age. The name on disk
 * is a random id and the type comes from the file's name, or else from the type
 * the browser gave, checked to be a plain `family/subtype` an image, video, audio
 * or PDF player takes: nothing the sender says reaches a path as written.
 *
 * Server-only.
 */

import { join } from "node:path";
import { randomUUID } from "node:crypto";
import type { ShowMedia } from "./shows";
import { loadEnv } from "@polaris/config";
import { showMedia } from "./media";
import { TOO_LARGE } from "@/lib/stream-cap";
import { pipeline } from "node:stream/promises";
import { Readable, Transform } from "node:stream";
import { mkdir, readdir, rm, stat } from "node:fs/promises";
import { createReadStream, createWriteStream } from "node:fs";
import { mimeForName, untrustedFileHeaders } from "@/lib/mime";
import { planRead, validatorHeaders, validatorsOf } from "@/lib/http-range";

export const MAX_UPLOAD_BYTES = 2 * 1024 * 1024 * 1024;
const KEEP_MS = 13 * 60 * 60 * 1000;

export interface TvUpload {
    readonly id: string;
    readonly mime: string;
    readonly media: ShowMedia;
}

const folder = (): string => join(loadEnv().POLARIS_DATA_DIR, "tv-show");

const held = new Map<string, TvUpload>();

export async function removeUpload(id: string): Promise<void> {
    held.delete(id);
    await rm(join(folder(), id), { force: true }).catch(() => undefined);
}

/**
 * Removes whatever no show can still name: anything older than a show lasts, and
 * anything written before this process started, since a restart forgot them all.
 */
export async function sweepTvUploads(now = Date.now()): Promise<void> {
    const started = now - process.uptime() * 1000;
    for (const name of await readdir(folder()).catch(() => [] as string[])) {
        const found = await stat(join(folder(), name)).catch(() => null);
        if (found && (found.mtimeMs < started || now - found.mtimeMs > KEEP_MS)) await removeUpload(name);
    }
}

/**
 * Writes the stream to disk under a fresh id. Null for a file a TV cannot show;
 * throws `TOO_LARGE` past the cap, leaving nothing behind.
 */
export async function saveUpload(
    name: string,
    body: ReadableStream<Uint8Array>,
    max = MAX_UPLOAD_BYTES,
    sentType = ""
): Promise<TvUpload | null> {
    // The name first; a file whose name says nothing (a phone's export, a name
    // with no extension) is taken at the type the sender's browser gave it.
    const mime = mimeForName(name) ?? sentType;
    const media = showMedia(mime);
    if (!media) return null;
    await mkdir(folder(), { recursive: true, mode: 0o700 });
    await sweepTvUploads();
    const id = randomUUID();
    let seen = 0;
    const cap = new Transform({
        transform(chunk: Buffer, _encoding, done) {
            seen += chunk.byteLength;
            done(seen > max ? new Error(TOO_LARGE) : null, chunk);
        }
    });
    try {
        await pipeline(
            Readable.fromWeb(body as Parameters<typeof Readable.fromWeb>[0]),
            cap,
            createWriteStream(join(folder(), id), { flags: "wx", mode: 0o600 })
        );
    } catch (error) {
        await removeUpload(id);
        throw error;
    }
    const upload = { id, mime, media };
    held.set(id, upload);
    return upload;
}

/** The file, whole or the slice asked for. The caller has already checked who is asking. */
export async function readUpload(id: string, request: Request): Promise<Response> {
    const upload = held.get(id);
    const found = upload ? await stat(join(folder(), id)).catch(() => null) : null;
    if (!upload || !found) return new Response("Not found", { status: 404 });
    const current = validatorsOf(found.size, found.mtime);
    const plan = planRead(
        request.headers.get("range"),
        request.headers.get("if-range"),
        found.size,
        current
    );
    const headers: Record<string, string> = {
        ...validatorHeaders(current),
        ...untrustedFileHeaders(upload.mime),
        "content-type": upload.mime,
        "content-disposition": "inline",
        "accept-ranges": "bytes"
    };
    if (plan.kind === "unsatisfiable") {
        return new Response(null, {
            status: 416,
            headers: { ...headers, "content-range": `bytes */${found.size}` }
        });
    }
    const range = plan.kind === "partial" ? plan.range : null;
    headers["content-length"] = String(range ? range.to - range.from + 1 : found.size);
    if (range) headers["content-range"] = `bytes ${range.from}-${range.to}/${found.size}`;
    const stream = createReadStream(
        join(folder(), id),
        range ? { start: range.from, end: range.to } : undefined
    );
    return new Response(Readable.toWeb(stream) as ReadableStream<Uint8Array>, {
        status: range ? 206 : 200,
        headers
    });
}
