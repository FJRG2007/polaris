/**
 * The encrypted Drive tree, browser half (docs/drive-e2ee-proposal.md 3.2-3.4).
 *
 * Names, sizes and keys are sealed and opened here; the server answers ids and
 * envelopes. Every folder key is unwrapped from its parent's, starting at the
 * root key `openDriveKeys` opens, and every folder record and file version is
 * checked against the Drive key's published signing key - or the key of a
 * generation a rotation replaced, for a record signed before it - before it is
 * trusted, so a server can neither inject a folder nor swap a file's blob.
 *
 * Keys live in this tab's memory only, for as long as the session object does.
 */

import type { NodeView } from "./handler";
import type { DriveE2eeBody } from "./schemas";
import { sendFile } from "@/components/transfers/move-file";
import { beginTransfer } from "@/components/transfers/transfer-store";
import * as thumbs from "./thumbnails";
import * as streams from "./stream-client";
import { fromText, toText } from "@/lib/chat/e2ee/base64url";
import { type Ed25519PrivateKey } from "@polaris/chat-crypto/ed25519";
import * as driveKeys from "@polaris/chat-crypto/drive-keys";
import * as content from "@polaris/chat-crypto/drive-content";
import {
    driveState,
    folderRecord,
    openDriveKeysOrWhy,
    ROOT_NODE_ID,
    signedByAny,
    versionRecord
} from "./key-client";

const ROUTE = "/api/drive/e2ee";
const BLOB_ROUTE = "/api/drive/e2ee/blob";
const FIRST_KEY_VERSION = 1;

export interface DriveSession {
    readonly userId: string;
    readonly padding: boolean;
    /** The current Drive key's signing key: what new records are signed with. */
    readonly signPublicKey: Uint8Array;
    /** The signing keys of generations a rotation replaced, newest first: records signed before it still verify. */
    readonly previousSignPublicKeys?: ReadonlyArray<Uint8Array>;
    readonly signingKey: Ed25519PrivateKey;
    /** Folder keys opened so far, by node id; the root's is there from the start. */
    readonly folderKeys: Map<string, Uint8Array>;
}

export type SessionRefusal = "unavailable" | "not-on" | "no-drive-key" | "locked" | "unverified";

/** Sessions closed so far: a key opened after its session closed is zeroed, never kept. */
const closed = new WeakSet<DriveSession>();

/** Keep `key` as the folder key of `id`, unless the session closed while it was being opened. */
function keepKey(session: DriveSession, id: string, key: Uint8Array): void {
    if (closed.has(session)) {
        key.fill(0);
        return;
    }
    session.folderKeys.set(id, key);
}

/** Whether a record was signed by this account's Drive key, current or replaced. */
function signedHere(
    session: DriveSession,
    signature: Uint8Array,
    purpose: driveKeys.DriveRecordPurpose,
    fields: ReadonlyArray<string | number | Uint8Array>
): Promise<boolean> {
    return signedByAny(
        [session.signPublicKey, ...(session.previousSignPublicKeys ?? [])],
        signature,
        purpose,
        fields
    );
}

/** Open the tree on this browser: refused while the feature is off, the account's switch is off, or this browser does not hold the account key. */
export async function openSession(): Promise<DriveSession | SessionRefusal> {
    const state = await driveState();
    if (!state || state.served === "off") return "unavailable";
    if (!state.key) return "no-drive-key";
    if (state.state !== "migrating" && state.state !== "on") return "not-on";
    const opened = await openDriveKeysOrWhy(state);
    if (typeof opened === "string") return opened;
    try {
        const { privateKey } = await driveKeys.driveSigningKeyPair(opened.driveKey);
        return {
            userId: opened.userId,
            padding: state.padding,
            signPublicKey: fromText(state.key.signPublicKey),
            previousSignPublicKeys: opened.previousSignPublicKeys,
            signingKey: privateKey,
            folderKeys: new Map([[ROOT_NODE_ID, opened.rootKey]])
        };
    } finally {
        opened.driveKey.fill(0);
    }
}

/** Forget every key the session opened. */
export function closeSession(session: DriveSession): void {
    closed.add(session);
    streams.closeStreams(session);
    for (const key of session.folderKeys.values()) key.fill(0);
    session.folderKeys.clear();
}

/**
 * A copy of a folder key the session holds, for a write that awaits between
 * reading the key and sealing under it: closing the session zeroes the
 * session's own copies, and a write still holding one of those would seal
 * under 32 zero bytes. The caller zeroes the copy when it is done.
 */
function heldKey(session: DriveSession, id: string): Uint8Array | null {
    return session.folderKeys.get(id)?.slice() ?? null;
}

async function post<T>(body: DriveE2eeBody): Promise<{ data: T | null; error: string | null }> {
    try {
        const response = await fetch(ROUTE, {
            method: "POST",
            headers: { "content-type": "application/json" },
            credentials: "same-origin",
            body: JSON.stringify(body)
        });
        const data = (await response.json().catch(() => null)) as (T & { error?: string }) | null;
        return response.ok
            ? { data, error: null }
            : {
                  data: null,
                  error: data?.error ?? (response.status === 404 ? "not-found" : "failed")
              };
    } catch {
        return { data: null, error: "offline" };
    }
}

/** One item of a folder as this browser opened it. `name` is null for an item whose envelope did not open or verify. */
export interface SealedEntry {
    readonly id: string;
    readonly parentId: string;
    readonly kind: "folder" | "file";
    readonly name: string | null;
    readonly size: number | null;
    readonly mimeType: string | null;
    readonly modifiedAt: number | null;
    /** Everything the sealed metadata held, kept in this tab so a rename or move seals it again whole. */
    readonly metadata: driveKeys.NodeMetadata | null;
    readonly node: NodeView;
}

async function openEntry(parentKey: Uint8Array, node: NodeView): Promise<SealedEntry> {
    const unreadable: SealedEntry = {
        id: node.id,
        parentId: node.parentId,
        kind: node.kind,
        name: null,
        size: null,
        mimeType: null,
        modifiedAt: null,
        metadata: null,
        node
    };
    try {
        const metadata = await driveKeys.openMetadata(parentKey, node.id, fromText(node.metadata));
        return {
            ...unreadable,
            name: metadata.name,
            size: typeof metadata.size === "number" ? metadata.size : null,
            mimeType: typeof metadata.mimeType === "string" ? metadata.mimeType : null,
            modifiedAt: typeof metadata.modifiedAt === "number" ? metadata.modifiedAt : null,
            metadata
        };
    } catch {
        return unreadable;
    }
}

export type ListResult =
    | {
          entries: SealedEntry[];
          /** The folder holds more than one listing reads (`LIST_MAX`): only the first are here. */
          truncated: boolean;
      }
    | { error: "locked" | "failed" | "offline" };

/** Listing pages one folder reads: past this many items the rest are not shown. */
const LIST_PAGES = 50;
export const LIST_MAX = LIST_PAGES * 1000;

/** Every child of a folder whose key the session holds, opened; folders first, then by name. */
export async function listFolder(session: DriveSession, parentId: string): Promise<ListResult> {
    const parentKey = session.folderKeys.get(parentId);
    if (!parentKey) return { error: "locked" };
    const views: NodeView[] = [];
    let after: string | undefined;
    let truncated = false;
    // Bounded: a folder of a million items is listed a thousand at a time, and
    // fifty pages is past anything a screen shows; the screen says when it stopped.
    for (let page = 0; page < LIST_PAGES; page++) {
        const answer = await post<{ nodes: NodeView[]; next: string | null }>({
            op: "nodes",
            parentId,
            ...(after ? { after } : {})
        });
        if (!answer.data) return { error: answer.error === "offline" ? "offline" : "failed" };
        views.push(...answer.data.nodes);
        if (!answer.data.next) break;
        after = answer.data.next;
        if (page === LIST_PAGES - 1) truncated = true;
    }
    const entries = await Promise.all(views.map((node) => openEntry(parentKey, node)));
    return { entries: sortEntries(entries), truncated };
}

export function sortEntries(entries: SealedEntry[]): SealedEntry[] {
    const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });
    return entries.sort((a, b) =>
        a.kind === b.kind
            ? collator.compare(a.name ?? "", b.name ?? "")
            : a.kind === "folder"
              ? -1
              : 1
    );
}

/** A child folder's key, unwrapped from its parent's and checked against the writer's signature. Null when it does not open. */
export async function openFolder(
    session: DriveSession,
    entry: SealedEntry
): Promise<Uint8Array | null> {
    const known = session.folderKeys.get(entry.id);
    if (known) return known;
    const parentKey = session.folderKeys.get(entry.parentId);
    if (!parentKey || entry.kind !== "folder") return null;
    const wrapped = fromText(entry.node.wrappedKey);
    const signed = await signedHere(
        session,
        fromText(entry.node.signature),
        "folder",
        folderRecord(entry.node, wrapped)
    );
    if (!signed) return null;
    try {
        const key = await driveKeys.unwrapFolderKey(parentKey, wrapped, {
            nodeId: entry.id,
            parentId: entry.parentId,
            keyVersion: entry.node.keyVersion
        });
        if (closed.has(session)) {
            key.fill(0);
            return null;
        }
        session.folderKeys.set(entry.id, key);
        return key;
    } catch {
        return null;
    }
}

export type WriteError =
    | "name-taken"
    | "locked"
    | "no-parent"
    | "cycle"
    | "tampered"
    | "held"
    | "not-on"
    | "too-big"
    | "file-too-large"
    | "storage-full"
    | "too-deep"
    | "offline"
    | "failed";

function writeError(error: string | null): WriteError {
    const known: ReadonlyArray<WriteError> = [
        "name-taken",
        "no-parent",
        "cycle",
        "held",
        "not-on",
        "too-big",
        "too-deep",
        "offline"
    ];
    return known.includes(error as WriteError) ? (error as WriteError) : "failed";
}

export async function createFolder(
    session: DriveSession,
    parentId: string,
    name: string
): Promise<{ id: string } | { error: WriteError }> {
    const parentKey = heldKey(session, parentId);
    if (!parentKey) return { error: "locked" };
    const id = crypto.randomUUID();
    const folderKey = driveKeys.generateFolderKey();
    const node = { id, parentId, keyVersion: FIRST_KEY_VERSION };
    let wrapped: Uint8Array;
    let metadata: Uint8Array;
    let tag: Uint8Array;
    let signature: Uint8Array;
    try {
        wrapped = await driveKeys.wrapFolderKey(parentKey, folderKey, {
            nodeId: id,
            parentId,
            keyVersion: FIRST_KEY_VERSION
        });
        [metadata, tag, signature] = await Promise.all([
            driveKeys.sealMetadata(parentKey, id, { name, modifiedAt: Date.now() }),
            driveKeys.nameTag(parentKey, name),
            driveKeys.signDriveRecord(session.signingKey, "folder", folderRecord(node, wrapped))
        ]);
    } catch {
        folderKey.fill(0);
        return { error: "failed" };
    } finally {
        parentKey.fill(0);
    }
    const answer = await post<{ id: string }>({
        op: "create-folder",
        id,
        parentId,
        keyVersion: FIRST_KEY_VERSION,
        wrappedKey: toText(wrapped),
        metadata: toText(metadata),
        nameTag: toText(tag),
        signature: toText(signature)
    });
    if (!answer.data) {
        folderKey.fill(0);
        return { error: writeError(answer.error) };
    }
    keepKey(session, id, folderKey);
    return { id };
}

/** The first "name (n).ext" no item of the folder holds, compared as the server's tag compares. */
export function freeName(name: string, taken: ReadonlySet<string>): string {
    if (!taken.has(driveKeys.normalizeName(name))) return name;
    const dot = name.lastIndexOf(".");
    const [base, extension] = dot > 0 ? [name.slice(0, dot), name.slice(dot)] : [name, ""];
    for (let n = 2; ; n++) {
        const candidate = `${base} (${n})${extension}`;
        if (!taken.has(driveKeys.normalizeName(candidate))) return candidate;
    }
}

/** Bytes of clear file read per step while sealing: whole chunks, so the sealer never holds more than one back. */
const READ_STEP = 16 * content.CONTENT_CHUNK_BYTES;
/** One upload block: the manifest's block, so a block is also what a resumed upload skips (3.3). */
const BLOCK_BYTES = content.MANIFEST_BLOCK_BYTES;
/** Blocks in flight at once; the sealer waits for a slot, so at most this many plus one are held. */
const PARALLEL_BLOCKS = 3;
/** Tries per block before the upload gives up; a dropped connection waits to come back without spending one. */
const BLOCK_TRIES = 5;

/** Statuses a block is worth sending again after: the server or the way to it, never the request. */
const retryable = (status: number) =>
    status === 0 || status === 408 || status === 429 || status >= 500;

function pause(ms: number, signal: AbortSignal): Promise<void> {
    return new Promise((resolve) => {
        const timer = setTimeout(resolve, ms);
        signal.addEventListener("abort", () => (clearTimeout(timer), resolve()), { once: true });
    });
}

/** Resolves once the browser is online again, or the upload is stopped. */
function backOnline(signal: AbortSignal): Promise<void> {
    if (typeof navigator === "undefined" || navigator.onLine !== false) return Promise.resolve();
    return new Promise((resolve) => {
        const done = () => (window.removeEventListener("online", done), resolve());
        window.addEventListener("online", done, { once: true });
        signal.addEventListener("abort", done, { once: true });
    });
}

/** A 413 that names a Drive limit, or the storage's own size refusal. */
function limitRefusal(body: string): WriteError {
    try {
        const named = (JSON.parse(body) as { error?: unknown }).error;
        if (named === "storageFull") return "storage-full";
        if (named === "fileTooLarge") return "file-too-large";
    } catch {
        // Not JSON: the storage's own refusal.
    }
    return "too-big";
}

class BlockRefused extends Error {
    constructor(
        public readonly status: number,
        public readonly body: string
    ) {
        super("Block refused");
    }
}

/**
 * Seal a file in this tab and upload it in 4 MiB blocks, three at a time.
 * Each block is retried on its own after a dropped connection or a server
 * error, and a block the server already holds costs nothing to send again, so
 * a flaky link resumes where it stopped instead of starting over. Nothing
 * clear leaves the tab; the file is committed only once every block is in.
 */
export async function uploadFile(
    session: DriveSession,
    parentId: string,
    file: File,
    options: { signal?: AbortSignal; name?: string } = {}
): Promise<{ id: string } | { error: WriteError | "stopped" }> {
    const name = options.name ?? file.name;
    const parentKey = heldKey(session, parentId);
    if (!parentKey) return { error: "locked" };
    const id = crypto.randomUUID();
    const versionId = crypto.randomUUID();
    const blobId = crypto.randomUUID();
    const sealedSize = content.sealedContentSize(content.paddedSize(file.size, session.padding));
    const stop = new AbortController();
    const signal = stop.signal;
    options.signal?.addEventListener("abort", () => stop.abort(), { once: true });
    if (options.signal?.aborted) stop.abort();
    const transfer = beginTransfer({
        name,
        way: "up",
        total: sealedSize,
        stop: () => stop.abort()
    });
    const sent = new Map<number, number>();
    const report = () =>
        transfer.moved(
            [...sent.values()].reduce((sum, bytes) => sum + bytes, 0),
            sealedSize
        );
    const blockUrl = (index: number) =>
        `${BLOB_ROUTE}?id=${blobId}&size=${sealedSize}&block=${index}`;

    const sendBlock = async (index: number, bytes: Uint8Array): Promise<void> => {
        for (let attempt = 1; ; attempt++) {
            await backOnline(signal);
            if (signal.aborted) return;
            const answer = await sendFile(
                blockUrl(index),
                new Blob([bytes as Uint8Array<ArrayBuffer>]),
                {
                    method: "PUT",
                    name,
                    listed: false,
                    signal,
                    onProgress: (moved) => {
                        sent.set(index, moved);
                        report();
                    }
                }
            );
            if (answer.ok) {
                sent.set(index, bytes.length);
                report();
                return;
            }
            if (answer.problem === "stopped" || signal.aborted) return;
            sent.set(index, 0);
            if (!retryable(answer.status) || attempt >= BLOCK_TRIES)
                throw new BlockRefused(answer.status, answer.body);
            // 1, 2, 4, 8 seconds: long enough for a restarted server, short enough to watch.
            await pause(1000 * 2 ** (attempt - 1), signal);
        }
    };

    const contentKey = content.generateContentKey();
    const inFlight = new Set<Promise<void>>();
    let failure: unknown = null;
    const launch = async (index: number, bytes: Uint8Array) => {
        while (inFlight.size >= PARALLEL_BLOCKS) await Promise.race(inFlight);
        if (failure) throw failure;
        const task: Promise<void> = sendBlock(index, bytes).then(
            () => void inFlight.delete(task),
            (error: unknown) => {
                inFlight.delete(task);
                failure ??= error;
            }
        );
        inFlight.add(task);
        // The first block makes the upload's folder on the storage. A storage
        // that checks before it creates (Google Drive) would make one folder
        // per block racing it, and the blocks would land apart.
        if (index === 0) {
            await task;
            if (failure) throw failure;
        }
    };

    try {
        const sealer = await content.createContentSealer(
            contentKey,
            { nodeId: id, versionId },
            file.size,
            session.padding
        );
        const hasher = content.createManifestHasher();
        let block = new Uint8Array(BLOCK_BYTES);
        let filled = 0;
        let index = 0;
        let total = 0;
        const keep = async (chunks: Uint8Array[]) => {
            for (const chunk of chunks) {
                await hasher.push(chunk);
                total += chunk.length;
                for (let at = 0; at < chunk.length;) {
                    const take = Math.min(BLOCK_BYTES - filled, chunk.length - at);
                    block.set(chunk.subarray(at, at + take), filled);
                    filled += take;
                    at += take;
                    if (filled === BLOCK_BYTES) {
                        await launch(index++, block);
                        block = new Uint8Array(BLOCK_BYTES);
                        filled = 0;
                    }
                }
            }
        };
        await keep([sealer.header()]);
        for (let at = 0; at < file.size; at += READ_STEP) {
            if (signal.aborted) break;
            await keep(
                await sealer.push(
                    new Uint8Array(await file.slice(at, at + READ_STEP).arrayBuffer())
                )
            );
        }
        if (!signal.aborted) {
            for await (const chunk of sealer.finishing()) await keep([chunk]);
            if (filled > 0) await launch(index, block.subarray(0, filled));
        }
        while (inFlight.size > 0) await Promise.race(inFlight);
        if (failure) throw failure;
        if (signal.aborted) {
            await dropUpload(blobId);
            transfer.stopped();
            return { error: "stopped" };
        }
        if (total !== sealedSize) throw new Error("Sealed size differs from the size declared");
        transfer.processing();
        const manifest = await hasher.finish();
        const wrapped = await driveKeys.wrapContentKey(parentKey, contentKey, {
            nodeId: id,
            versionId,
            keyVersion: FIRST_KEY_VERSION
        });
        const [metadata, tag, signature] = await Promise.all([
            driveKeys.sealMetadata(parentKey, id, {
                name,
                size: file.size,
                mimeType: file.type || undefined,
                modifiedAt: file.lastModified || Date.now(),
                manifest: toText(manifest)
            }),
            driveKeys.nameTag(parentKey, name),
            driveKeys.signDriveRecord(
                session.signingKey,
                "version",
                versionRecord({ id, versionId }, file.size, manifest, wrapped)
            )
        ]);
        const commit = () =>
            post<{ id: string }>({
                op: "create-file",
                id,
                parentId,
                versionId,
                blobId,
                sealedSize,
                keyVersion: FIRST_KEY_VERSION,
                wrappedKey: toText(wrapped),
                metadata: toText(metadata),
                nameTag: toText(tag),
                signature: toText(signature)
            });
        const unanswered = (error: string | null) => error === "offline" || error === "failed";
        let answer = await commit();
        // The same commit again: the server may still be joining the blocks, and one already in answers with its id.
        for (
            let attempt = 1;
            !answer.data && unanswered(answer.error) && attempt < BLOCK_TRIES && !signal.aborted;
            attempt++
        ) {
            await pause(1000 * 2 ** (attempt - 1), signal);
            await backOnline(signal);
            answer = await commit();
        }
        if (!answer.data) {
            // The blob is dropped by a refused commit; blocks of one that never assembled go here.
            if (!unanswered(answer.error)) await dropUpload(blobId);
            const error = writeError(answer.error);
            transfer.failed({ problem: "refused" });
            return { error };
        }
        transfer.done();
        // The preview is made here, while the clear file and its key are in
        // hand, and sealed before it leaves (3.5). A file without one still opens.
        await (async () => {
            const picture = await thumbs.makeThumbnail(file);
            if (!picture) return;
            const sealedThumb = await thumbs.sealThumbnail(
                contentKey,
                { nodeId: id, versionId },
                picture
            );
            await post<{ id: string }>({ op: "set-thumbnail", id, thumbnail: toText(sealedThumb) });
        })().catch(() => undefined);
        return { id };
    } catch (error) {
        stop.abort();
        await Promise.allSettled(inFlight);
        await dropUpload(blobId);
        const refused = error instanceof BlockRefused ? error : null;
        const reason: WriteError = refused
            ? refused.status === 413
                ? limitRefusal(refused.body)
                : refused.status === 0
                  ? "offline"
                  : writeError(refused.body)
            : "failed";
        transfer.failed({ problem: reason === "offline" ? "dropped" : "refused" });
        return { error: reason };
    } finally {
        contentKey.fill(0);
        parentKey.fill(0);
    }
}

/** Drop the blocks of an upload that will not be committed. Best effort: what is left is swept after a week. */
async function dropUpload(blobId: string): Promise<void> {
    await fetch(`${BLOB_ROUTE}?upload=${blobId}`, {
        method: "DELETE",
        credentials: "same-origin"
    }).catch(() => undefined);
}
export type OpenError = "locked" | "tampered" | "offline" | "failed" | "stopped";

/**
 * Clear bytes held as raw chunks before they are folded into a Blob: a Blob
 * is the browser's to keep, and it can move a large one to disk where an
 * array of chunks stays in the tab's memory whole.
 */
const FOLD_BYTES = 32 * 1024 * 1024;

/**
 * A file's clear bytes, opened in this tab. Every chunk is authenticated as it
 * arrives, and the whole blob is checked against the uploader's signed
 * manifest before anything is handed over, so a swapped or truncated blob is
 * refused rather than saved.
 */
export async function openFile(
    session: DriveSession,
    entry: SealedEntry,
    options: { signal?: AbortSignal } = {}
): Promise<Blob | { error: OpenError }> {
    const parentKey = session.folderKeys.get(entry.parentId);
    const { versionId, sealedSize } = entry.node;
    if (
        !parentKey ||
        entry.kind !== "file" ||
        !versionId ||
        sealedSize === null ||
        entry.size === null
    )
        return { error: "locked" };
    let contentKey: Uint8Array;
    const wrapped = fromText(entry.node.wrappedKey);
    try {
        contentKey = await driveKeys.unwrapContentKey(parentKey, wrapped, {
            nodeId: entry.id,
            versionId,
            keyVersion: entry.node.keyVersion
        });
    } catch {
        return { error: "tampered" };
    }
    try {
        let response: Response;
        try {
            response = await fetch(`${BLOB_ROUTE}?node=${entry.id}`, {
                credentials: "same-origin",
                cache: "no-store",
                signal: options.signal
            });
        } catch {
            return { error: options.signal?.aborted ? "stopped" : "offline" };
        }
        if (!response.ok || !response.body) return { error: "failed" };
        const hasher = content.createManifestHasher();
        const reader = response.body.getReader();
        const folded: Blob[] = [];
        let clear: Uint8Array<ArrayBuffer>[] = [];
        let clearBytes = 0;
        let pending = new Uint8Array(0);
        let opener: Awaited<ReturnType<typeof content.createContentOpener>> | null = null;
        let chunk = 0;
        let seen = 0;
        const drain = async (final: boolean) => {
            if (!opener) {
                if (pending.length < content.CONTENT_HEADER_BYTES) return;
                opener = await content.createContentOpener(
                    contentKey,
                    { nodeId: entry.id, versionId },
                    pending.subarray(0, content.CONTENT_HEADER_BYTES),
                    sealedSize
                );
                pending = pending.slice(content.CONTENT_HEADER_BYTES);
            }
            // Open whole sealed chunks; the short last one only once the stream ended.
            const whole = Math.floor(pending.length / content.SEALED_CHUNK_BYTES);
            const take = final ? pending.length : whole * content.SEALED_CHUNK_BYTES;
            if (take === 0) return;
            const opened = await opener.open(chunk, pending.subarray(0, take));
            chunk += Math.ceil(take / content.SEALED_CHUNK_BYTES);
            clear.push(opened as Uint8Array<ArrayBuffer>);
            clearBytes += opened.length;
            if (clearBytes >= FOLD_BYTES) {
                folded.push(new Blob(clear));
                clear = [];
                clearBytes = 0;
            }
            pending = pending.slice(take);
        };
        try {
            for (;;) {
                if (options.signal?.aborted) {
                    await reader.cancel().catch(() => undefined);
                    return { error: "stopped" };
                }
                const read = await reader.read();
                if (read.done) break;
                seen += read.value.length;
                if (seen > sealedSize) return { error: "tampered" };
                await hasher.push(read.value);
                const joined = new Uint8Array(pending.length + read.value.length);
                joined.set(pending);
                joined.set(read.value, pending.length);
                pending = joined;
                await drain(false);
            }
            if (seen !== sealedSize) return { error: "tampered" };
            await drain(true);
        } catch (error) {
            if (options.signal?.aborted) return { error: "stopped" };
            return { error: error instanceof content.ContentOpenError ? "tampered" : "failed" };
        }
        if (!opener || chunk !== (opener as { chunks: number }).chunks)
            return { error: "tampered" };
        const manifest = await hasher.finish();
        const signed = await signedHere(
            session,
            fromText(entry.node.signature),
            "version",
            versionRecord({ id: entry.id, versionId }, entry.size, manifest, wrapped)
        );
        if (!signed) return { error: "tampered" };
        // The padding is zeros past the clear size the signed record names.
        return new Blob([...folded, ...clear], {
            type: entry.mimeType ?? "application/octet-stream"
        }).slice(0, entry.size, entry.mimeType ?? "application/octet-stream");
    } finally {
        contentKey.fill(0);
    }
}

/** Rename in place: the name sealed again and a new tag; the node's key, record and other facts are untouched. */
export async function renameNode(
    session: DriveSession,
    entry: SealedEntry,
    name: string
): Promise<{ id: string } | { error: WriteError }> {
    const parentKey = heldKey(session, entry.parentId);
    if (!parentKey) return { error: "locked" };
    let metadata: Uint8Array;
    let tag: Uint8Array;
    try {
        [metadata, tag] = await Promise.all([
            driveKeys.sealMetadata(parentKey, entry.id, { ...knownFacts(entry), name }),
            driveKeys.nameTag(parentKey, name)
        ]);
    } catch {
        return { error: "failed" };
    } finally {
        parentKey.fill(0);
    }
    const answer = await post<{ id: string }>({
        op: "update-node",
        id: entry.id,
        parentId: entry.parentId,
        keyVersion: entry.node.keyVersion,
        wrappedKey: entry.node.wrappedKey,
        metadata: toText(metadata),
        nameTag: toText(tag),
        signature: entry.node.signature
    });
    return answer.data ? { id: entry.id } : { error: writeError(answer.error) };
}

/** What the entry's sealed metadata held, or the facts the listing kept when it was not opened whole. */
function knownFacts(entry: SealedEntry): driveKeys.NodeMetadata {
    return (
        entry.metadata ?? {
            name: entry.name ?? "",
            ...(entry.size !== null ? { size: entry.size } : {}),
            ...(entry.mimeType ? { mimeType: entry.mimeType } : {}),
            modifiedAt: entry.modifiedAt ?? Date.now()
        }
    );
}

/** The signed manifest hash of a file's blob: from its sealed metadata, or hashed from the blob for a file sealed before it was kept there. */
async function manifestOf(entry: SealedEntry, signal?: AbortSignal): Promise<Uint8Array | null> {
    const kept = entry.metadata?.manifest;
    if (typeof kept === "string") {
        try {
            const bytes = fromText(kept);
            if (bytes.length === 32) return bytes;
        } catch {
            // Not base64url: hashed from the blob below, and the signature decides.
        }
    }
    try {
        const response = await fetch(`${BLOB_ROUTE}?node=${entry.id}`, {
            credentials: "same-origin",
            cache: "no-store",
            signal
        });
        if (!response.ok || !response.body) return null;
        const hasher = content.createManifestHasher();
        const reader = response.body.getReader();
        for (;;) {
            const read = await reader.read();
            if (read.done) break;
            await hasher.push(read.value);
        }
        return await hasher.finish();
    } catch {
        return null;
    }
}

/**
 * Move a node into another folder whose key the session holds. One key is
 * rewrapped under the destination's key and its record signed again, whatever
 * the subtree holds (3.2). The record already there is verified first: a key
 * the server swapped is refused, never signed over. `name` moves it under
 * another name, for a clash the person chose to keep both of.
 */
export async function moveNode(
    session: DriveSession,
    entry: SealedEntry,
    parentId: string,
    options: { name?: string; signal?: AbortSignal } = {}
): Promise<{ id: string } | { error: WriteError }> {
    if (parentId === entry.parentId && !options.name) return { id: entry.id };
    if (parentId === entry.id) return { error: "no-parent" };
    if (!entry.name) return { error: "locked" };
    const fromKey = heldKey(session, entry.parentId);
    const toKey = heldKey(session, parentId);
    try {
        if (!fromKey || !toKey) return { error: "locked" };
        return await moveUnder(session, entry, parentId, fromKey, toKey, {
            ...options,
            name: options.name ?? entry.name
        });
    } catch {
        return { error: "failed" };
    } finally {
        fromKey?.fill(0);
        toKey?.fill(0);
    }
}

async function moveUnder(
    session: DriveSession,
    entry: SealedEntry,
    parentId: string,
    fromKey: Uint8Array,
    toKey: Uint8Array,
    options: { name: string; signal?: AbortSignal }
): Promise<{ id: string } | { error: WriteError }> {
    const keyVersion = entry.node.keyVersion;
    const facts = { ...knownFacts(entry), name: options.name };
    let wrapped: Uint8Array;
    let signature: Uint8Array;
    if (entry.kind === "folder") {
        const opened = await openFolder(session, entry);
        if (!opened) return { error: "tampered" };
        const folderKey = opened.slice();
        try {
            wrapped = await driveKeys.wrapFolderKey(toKey, folderKey, {
                nodeId: entry.id,
                parentId,
                keyVersion
            });
        } finally {
            folderKey.fill(0);
        }
        signature = await driveKeys.signDriveRecord(
            session.signingKey,
            "folder",
            folderRecord({ id: entry.id, parentId, keyVersion }, wrapped)
        );
    } else {
        const versionId = entry.node.versionId;
        if (!versionId || entry.size === null) return { error: "locked" };
        const manifest = await manifestOf(entry, options.signal);
        if (!manifest) return { error: "offline" };
        const oldWrapped = fromText(entry.node.wrappedKey);
        const signed = await signedHere(
            session,
            fromText(entry.node.signature),
            "version",
            versionRecord({ id: entry.id, versionId }, entry.size, manifest, oldWrapped)
        );
        if (!signed) return { error: "tampered" };
        let contentKey: Uint8Array;
        try {
            contentKey = await driveKeys.unwrapContentKey(fromKey, oldWrapped, {
                nodeId: entry.id,
                versionId,
                keyVersion
            });
        } catch {
            return { error: "tampered" };
        }
        try {
            wrapped = await driveKeys.wrapContentKey(toKey, contentKey, {
                nodeId: entry.id,
                versionId,
                keyVersion
            });
        } finally {
            contentKey.fill(0);
        }
        signature = await driveKeys.signDriveRecord(
            session.signingKey,
            "version",
            versionRecord({ id: entry.id, versionId }, entry.size, manifest, wrapped)
        );
        Object.assign(facts, { manifest: toText(manifest) });
    }
    const [metadata, tag] = await Promise.all([
        driveKeys.sealMetadata(toKey, entry.id, facts),
        driveKeys.nameTag(toKey, facts.name)
    ]);
    const answer = await post<{ id: string }>({
        op: "update-node",
        id: entry.id,
        parentId,
        keyVersion,
        wrappedKey: toText(wrapped),
        metadata: toText(metadata),
        nameTag: toText(tag),
        signature: toText(signature)
    });
    return answer.data ? { id: entry.id } : { error: writeError(answer.error) };
}
/** Delete a node and, for a folder, everything in it. */
export async function deleteNode(
    session: DriveSession,
    entry: SealedEntry
): Promise<true | { error: WriteError }> {
    const answer = await post<{ deleted: true }>({ op: "delete-node", id: entry.id });
    if (!answer.data) return { error: writeError(answer.error) };
    const key = session.folderKeys.get(entry.id);
    if (key) {
        key.fill(0);
        session.folderKeys.delete(entry.id);
    }
    return true;
}

/** Folders a restored path may name: past this, the rest is dropped and the view opens where it stopped. */
const PATH_MAX = 64;

/**
 * Open a chain of folder ids from the root, as a link or a reload names it.
 * Each step is checked to sit under the one before it and to open under its
 * key; the trail stops at the first that does not, so a stale or forged link
 * opens as far as it is true.
 */
export async function openPath(
    session: DriveSession,
    ids: ReadonlyArray<string>
): Promise<{ id: string; name: string }[]> {
    const trail: { id: string; name: string }[] = [];
    let parent = ROOT_NODE_ID;
    for (const id of ids.slice(0, PATH_MAX)) {
        const parentKey = session.folderKeys.get(parent);
        const answer = await post<{ node: NodeView }>({ op: "node", id });
        const node = answer.data?.node;
        if (!parentKey || !node || node.parentId !== parent || node.kind !== "folder") break;
        const entry = await openEntry(parentKey, node);
        if (!entry.name || !(await openFolder(session, entry))) break;
        trail.push({ id, name: entry.name });
        parent = id;
    }
    return trail;
}

/**
 * Sealed thumbnails of these files, opened with their folder's key, as
 * object URLs the caller revokes. Asked a screen at a time; a file without
 * one, or one that does not open, is left out.
 */
export async function loadThumbnails(
    session: DriveSession,
    entries: ReadonlyArray<SealedEntry>
): Promise<Map<string, string>> {
    const wanted = entries.filter(
        (entry) =>
            entry.kind === "file" && thumbs.thumbnailable(entry.mimeType) && entry.node.versionId
    );
    const urls = new Map<string, string>();
    for (let at = 0; at < wanted.length; at += 100) {
        const page = wanted.slice(at, at + 100);
        const answer = await post<{ thumbnails: Record<string, string> }>({
            op: "thumbnails",
            ids: page.map((entry) => entry.id)
        });
        if (!answer.data) break;
        for (const entry of page) {
            const sealed = answer.data.thumbnails[entry.id];
            const parentKey = session.folderKeys.get(entry.parentId);
            if (!sealed || !parentKey) continue;
            const picture = await thumbs.openEntryThumbnail(parentKey, entry, sealed);
            if (picture)
                urls.set(
                    entry.id,
                    URL.createObjectURL(
                        new Blob([picture as Uint8Array<ArrayBuffer>], { type: "image/webp" })
                    )
                );
        }
    }
    return urls;
}
