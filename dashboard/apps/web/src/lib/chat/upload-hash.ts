/**
 * The SHA-256 of a file about to be sent, worked out in the browser so the
 * composer can ask the server whether those bytes are already stored before it
 * uploads them (`/uploads/reuse`).
 *
 * Read as a stream and fed to an incremental hash: the file is never held whole,
 * so a file of a gigabyte costs a chunk of memory and not a gigabyte. A file big
 * enough to be felt is hashed in a Web Worker, so the page keeps answering while
 * it is read.
 */

import { sha256 } from "@noble/hashes/sha2.js";

/** Below this the question costs as much as the answer saves. */
export const REUSE_MIN_BYTES = 128 * 1024;
/** From this size the hashing is moved off the page's thread. */
const WORKER_FROM_BYTES = 8 * 1024 * 1024;

/** Lowercase hex, as the server keeps it. */
function hex(bytes: Uint8Array): string {
    let out = "";
    for (const byte of bytes) out += byte.toString(16).padStart(2, "0");
    return out;
}

/** Hash a blob in this thread, a chunk at a time. Also what the worker runs. */
export async function hashBlob(blob: Blob, signal?: AbortSignal): Promise<string> {
    const hash = sha256.create();
    const reader = blob.stream().getReader();
    try {
        for (;;) {
            if (signal?.aborted) throw new DOMException("Stopped", "AbortError");
            const { done, value } = await reader.read();
            if (done) break;
            hash.update(value);
        }
    } finally {
        reader.releaseLock();
    }
    return hex(hash.digest());
}

/** One worker for the page, started on the first large file. */
let worker: Worker | null = null;

function hashInWorker(blob: Blob, signal?: AbortSignal): Promise<string> {
    return new Promise((resolve, reject) => {
        const own = (worker ??= new Worker(new URL("./upload-hash-worker.ts", import.meta.url), {
            type: "module",
            name: "Upload hash"
        }));
        const stop = (): void => {
            // A stopped hash cannot be told to quit: the worker is dropped and the
            // next file starts a fresh one.
            own.terminate();
            if (worker === own) worker = null;
            reject(new DOMException("Stopped", "AbortError"));
        };
        if (signal?.aborted) return stop();
        signal?.addEventListener("abort", stop, { once: true });
        own.onmessage = (event: MessageEvent<{ hash?: string; failed?: boolean }>) => {
            signal?.removeEventListener("abort", stop);
            if (event.data.hash) resolve(event.data.hash);
            else reject(new Error("The file could not be hashed"));
        };
        own.onerror = () => {
            signal?.removeEventListener("abort", stop);
            if (worker === own) worker = null;
            reject(new Error("The file could not be hashed"));
        };
        own.postMessage({ blob });
    });
}

/**
 * The hash of a file, or null when it should simply be uploaded: too small to be
 * worth asking about, or unreadable. Never throws for anything but a stop.
 */
export async function hashForReuse(blob: Blob, signal?: AbortSignal): Promise<string | null> {
    if (blob.size < REUSE_MIN_BYTES) return null;
    try {
        if (blob.size >= WORKER_FROM_BYTES && typeof Worker !== "undefined") {
            return await hashInWorker(blob, signal).catch((caught: unknown) => {
                if (caught instanceof DOMException && caught.name === "AbortError") throw caught;
                // A worker that will not start: the page's thread does it, in chunks.
                return hashBlob(blob, signal);
            });
        }
        return await hashBlob(blob, signal);
    } catch (caught) {
        if (caught instanceof DOMException && caught.name === "AbortError") throw caught;
        return null;
    }
}

/** What the composer needs from the answer to carry on as if it had uploaded. */
export interface ReusedUpload {
    readonly id: string;
}

/**
 * Ask whether the sender already sent these bytes.
 *
 * @returns the staged upload to name in the message, or null to upload as usual
 *   (not found, refused, offline - none of them is a reason not to send).
 */
export async function askToReuse(
    channelId: string,
    file: File,
    spoiler: boolean,
    signal?: AbortSignal
): Promise<ReusedUpload | null> {
    const hash = await hashForReuse(file, signal);
    if (!hash) return null;
    const answer = await fetch(`/api/chat/channels/${channelId}/uploads/reuse`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ sha256: hash, name: file.name, type: file.type, spoiler }),
        signal
    }).catch((caught: unknown) => {
        if (caught instanceof DOMException && caught.name === "AbortError") throw caught;
        return null;
    });
    if (!answer?.ok) return null;
    const body: unknown = await answer.json().catch(() => null);
    if (typeof body !== "object" || body === null) return null;
    const { found, id } = body as { found?: unknown; id?: unknown };
    return found === true && typeof id === "string" && id ? { id } : null;
}
