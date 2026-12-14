/**
 * Seekable streams of encrypted Drive files (docs/drive-e2ee-proposal.md 3.4).
 *
 * A media element asks for byte ranges; the service worker (`public/sw.js`)
 * answers requests to `/__polaris/e2ee-stream/<token>` by asking this tab for
 * the range. This tab fetches only the sealed chunks the range needs, opens
 * them and hands the clear bytes back. The content key never leaves the tab:
 * the worker only carries bytes, and a token means nothing once the tab
 * closes the stream or goes away.
 *
 * Before a stream opens, the file's version record is verified against the
 * Drive signing key with the manifest kept in its sealed metadata, so the key
 * that opens the chunks is the one the uploader signed; each chunk is then
 * authenticated under that key, bound to its node, version and position.
 */

import { fromText } from "@/lib/chat/e2ee/base64url";
import * as driveKeys from "@polaris/chat-crypto/drive-keys";
import * as content from "@polaris/chat-crypto/drive-content";
import type { SealedEntry, DriveSession } from "./tree-client";

export const STREAM_PREFIX = "/__polaris/e2ee-stream/";
const BLOB_ROUTE = "/api/drive/e2ee/blob";
/** Clear bytes one answer carries at most: a media element asks again for the rest. */
const ANSWER_MAX = 4 * 1024 * 1024;
const RANGE = /^bytes=(\d*)-(\d*)$/;

type Opener = Awaited<ReturnType<typeof content.createContentOpener>>;

interface Stream {
    readonly session: DriveSession;
    readonly entry: SealedEntry;
    readonly size: number;
    readonly sealedSize: number;
    readonly mimeType: string;
    readonly opener: Opener;
}

const streams = new Map<string, Stream>();
const closedSessions = new WeakSet<DriveSession>();
let listening = false;

/** What the worker turns into a Response. */
export interface StreamAnswer {
    readonly status: number;
    readonly headers: Record<string, string>;
    readonly body: ArrayBuffer | null;
}

/**
 * Whether this tab can stream: a service worker controls it and is one that
 * answers these streams (an older one, still in charge until it updates,
 * does not). Without one, a file opens whole.
 */
export async function canStream(): Promise<boolean> {
    const worker =
        typeof navigator !== "undefined" && "serviceWorker" in navigator
            ? navigator.serviceWorker.controller
            : null;
    if (!worker) return false;
    const channel = new MessageChannel();
    return new Promise<boolean>((resolve) => {
        const timer = setTimeout(() => resolve(false), 1000);
        channel.port1.onmessage = (message) => {
            clearTimeout(timer);
            resolve(message.data === "polaris:e2ee-pong");
        };
        worker.postMessage({ type: "polaris:e2ee-ping" }, [channel.port2]);
    });
}

/**
 * Open a file as a seekable stream and give back the address a media element
 * plays. Null when it cannot stream here (no worker, or a file sealed before
 * its manifest was kept in its metadata); "tampered" when its record or
 * header does not verify.
 */
export async function openStream(
    session: DriveSession,
    entry: SealedEntry
): Promise<string | null | "tampered"> {
    const parentKey = session.folderKeys.get(entry.parentId);
    const { versionId, sealedSize } = entry.node;
    const manifestText = entry.metadata?.manifest;
    if (
        !parentKey ||
        entry.kind !== "file" ||
        !versionId ||
        sealedSize === null ||
        entry.size === null ||
        typeof manifestText !== "string"
    )
        return null;
    if (!(await canStream())) return null;
    const wrapped = fromText(entry.node.wrappedKey);
    const record = [entry.id, versionId, entry.size, fromText(manifestText), wrapped];
    if (
        !(await driveKeys.verifyDriveRecord(
            session.signPublicKey,
            fromText(entry.node.signature),
            "version",
            record
        ))
    )
        return "tampered";
    let contentKey: Uint8Array;
    try {
        contentKey = await driveKeys.unwrapContentKey(parentKey, wrapped, {
            nodeId: entry.id,
            versionId,
            keyVersion: entry.node.keyVersion
        });
    } catch {
        return "tampered";
    }
    try {
        const header = await sealedBytes(entry.id, 0, content.CONTENT_HEADER_BYTES, sealedSize);
        if (!header) return null;
        const opener = await content.createContentOpener(
            contentKey,
            { nodeId: entry.id, versionId },
            header,
            sealedSize
        );
        if (closedSessions.has(session)) return null;
        const token = crypto.randomUUID();
        streams.set(token, {
            session,
            entry,
            size: entry.size,
            sealedSize,
            mimeType: entry.mimeType ?? "application/octet-stream",
            opener
        });
        listen();
        return `${STREAM_PREFIX}${token}`;
    } catch (error) {
        if (error instanceof content.ContentOpenError) return "tampered";
        return null;
    } finally {
        // The opener holds the AES key it derived; the raw content key is not needed again.
        contentKey.fill(0);
    }
}

/** Forget a stream: its address answers 404 from now on. */
export function closeStream(url: string): void {
    if (url.startsWith(STREAM_PREFIX)) streams.delete(url.slice(STREAM_PREFIX.length));
}

/** Forget every stream a session opened, with the keys they hold. */
export function closeStreams(session: DriveSession): void {
    closedSessions.add(session);
    for (const [token, stream] of streams) if (stream.session === session) streams.delete(token);
}

/** Sealed bytes `[start, end)` of a file's blob; a source without ranged reads answers whole and is cut here. */
async function sealedBytes(
    nodeId: string,
    start: number,
    end: number,
    sealedSize: number
): Promise<Uint8Array | null> {
    const response = await fetch(`${BLOB_ROUTE}?node=${nodeId}`, {
        credentials: "same-origin",
        cache: "no-store",
        headers: { range: `bytes=${start}-${end - 1}` }
    }).catch(() => null);
    if (!response?.ok) return null;
    const bytes = new Uint8Array(await response.arrayBuffer());
    if (response.status === 206) return bytes.length === end - start ? bytes : null;
    return bytes.length === sealedSize ? bytes.slice(start, end) : null;
}

/** The clear range a Range header asks for, bounded to the file and to one answer. */
export function clearRange(
    header: string | null,
    size: number
): { start: number; end: number } | null {
    if (size === 0) return null;
    const match = header ? RANGE.exec(header.trim()) : null;
    let start = 0;
    let end = size;
    if (match) {
        if (match[1] === "" && match[2] === "") return null;
        if (match[1] === "") {
            start = Math.max(0, size - Number(match[2]));
        } else {
            start = Number(match[1]);
            if (match[2] !== "") end = Math.min(size, Number(match[2]) + 1);
        }
    }
    if (start >= size || end <= start) return null;
    return { start, end: Math.min(end, start + ANSWER_MAX) };
}

/** Answer one range of a stream: 206 with the clear bytes, 416 outside the file, 404 for a stream this tab does not hold. */
export async function answerRange(
    token: string,
    rangeHeader: string | null
): Promise<StreamAnswer> {
    const stream = streams.get(token);
    if (!stream) return { status: 404, headers: {}, body: null };
    const range = clearRange(rangeHeader, stream.size);
    if (!range)
        return { status: 416, headers: { "content-range": `bytes */${stream.size}` }, body: null };
    try {
        const cipher = content.cipherRangeFor(range.start, range.end, stream.sealedSize);
        const sealed = await sealedBytes(
            stream.entry.id,
            cipher.cipherStart,
            cipher.cipherEnd,
            stream.sealedSize
        );
        if (!sealed) return { status: 502, headers: {}, body: null };
        const clear = await content.openContentRange(
            stream.opener,
            { ...range, firstChunk: cipher.firstChunk },
            sealed
        );
        const body = clear.slice().buffer;
        return {
            status: 206,
            headers: {
                "content-type": stream.mimeType,
                "content-length": String(clear.length),
                "content-range": `bytes ${range.start}-${range.start + clear.length - 1}/${stream.size}`,
                "accept-ranges": "bytes",
                "cache-control": "no-store"
            },
            body
        };
    } catch {
        // A chunk that does not open is never played.
        return { status: 502, headers: {}, body: null };
    }
}

function listen(): void {
    if (listening || !("serviceWorker" in navigator)) return;
    listening = true;
    navigator.serviceWorker.addEventListener("message", (event: MessageEvent) => {
        const data = event.data as { type?: unknown; token?: unknown; range?: unknown } | null;
        const port = event.ports[0];
        if (!port || data?.type !== "polaris:e2ee-range" || typeof data.token !== "string") return;
        void answerRange(data.token, typeof data.range === "string" ? data.range : null).then(
            (answer) => port.postMessage(answer, answer.body ? [answer.body] : [])
        );
    });
}
