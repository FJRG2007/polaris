/**
 * The encrypted Drive tree, browser half (docs/drive-e2ee-proposal.md 3.2-3.4).
 *
 * Names, sizes and keys are sealed and opened here; the server answers ids and
 * envelopes. Every folder key is unwrapped from its parent's, starting at the
 * root key `openDriveKeys` opens, and every folder record and file version is
 * checked against the Drive key's published signing key before it is trusted,
 * so a server can neither inject a folder nor swap a file's blob.
 *
 * Keys live in this tab's memory only, for as long as the session object does.
 */

import type { NodeView } from "./handler";
import type { DriveE2eeBody } from "./schemas";
import { sendFile } from "@/components/transfers/move-file";
import { fromText, toText } from "@/lib/chat/e2ee/base64url";
import * as driveKeys from "@polaris/chat-crypto/drive-keys";
import * as content from "@polaris/chat-crypto/drive-content";
import { driveState, openDriveKeys, ROOT_NODE_ID } from "./key-client";
import { randomUuid } from "@polaris/core";

const ROUTE = "/api/drive/e2ee";
const BLOB_ROUTE = "/api/drive/e2ee/blob";
const FIRST_KEY_VERSION = 1;

export interface DriveSession {
    readonly userId: string;
    readonly padding: boolean;
    readonly signPublicKey: Uint8Array;
    readonly signingKey: CryptoKey;
    /** Folder keys opened so far, by node id; the root's is there from the start. */
    readonly folderKeys: Map<string, Uint8Array>;
}

export type SessionRefusal = "unavailable" | "not-on" | "no-drive-key" | "locked";

/** Open the tree on this browser: refused while the feature is off, the account's switch is off, or this browser does not hold the account key. */
export async function openSession(): Promise<DriveSession | SessionRefusal> {
    const state = await driveState();
    if (!state || state.served === "off") return "unavailable";
    if (!state.key) return "no-drive-key";
    if (state.state !== "migrating" && state.state !== "on") return "not-on";
    const opened = await openDriveKeys(state);
    if (!opened) return "locked";
    try {
        const { privateKey } = await driveKeys.driveSigningKeyPair(opened.driveKey);
        return {
            userId: opened.userId,
            padding: state.padding,
            signPublicKey: fromText(state.key.signPublicKey),
            signingKey: privateKey,
            folderKeys: new Map([[ROOT_NODE_ID, opened.rootKey]])
        };
    } finally {
        opened.driveKey.fill(0);
    }
}

/** Forget every key the session opened. */
export function closeSession(session: DriveSession): void {
    for (const key of session.folderKeys.values()) key.fill(0);
    session.folderKeys.clear();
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
        return response.ok ? { data, error: null } : { data: null, error: data?.error ?? (response.status === 404 ? "not-found" : "failed") };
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
    readonly node: NodeView;
}

const folderRecord = (node: { id: string; parentId: string; keyVersion: number }, wrappedKey: Uint8Array) => [node.id, node.parentId, node.keyVersion, wrappedKey];
const versionRecord = (node: { id: string; versionId: string }, size: number, manifest: Uint8Array, wrappedKey: Uint8Array) => [node.id, node.versionId, size, manifest, wrappedKey];

async function openEntry(parentKey: Uint8Array, node: NodeView): Promise<SealedEntry> {
    const unreadable: SealedEntry = { id: node.id, parentId: node.parentId, kind: node.kind, name: null, size: null, mimeType: null, modifiedAt: null, node };
    try {
        const metadata = await driveKeys.openMetadata(parentKey, node.id, fromText(node.metadata));
        return {
            ...unreadable,
            name: metadata.name,
            size: typeof metadata.size === "number" ? metadata.size : null,
            mimeType: typeof metadata.mimeType === "string" ? metadata.mimeType : null,
            modifiedAt: typeof metadata.modifiedAt === "number" ? metadata.modifiedAt : null
        };
    } catch {
        return unreadable;
    }
}

export type ListResult = { entries: SealedEntry[] } | { error: "locked" | "failed" | "offline" };

/** Every child of a folder whose key the session holds, opened; folders first, then by name. */
export async function listFolder(session: DriveSession, parentId: string): Promise<ListResult> {
    const parentKey = session.folderKeys.get(parentId);
    if (!parentKey) return { error: "locked" };
    const views: NodeView[] = [];
    let after: string | undefined;
    // Bounded: a folder of a million items is listed a thousand at a time, and
    // fifty pages is past anything a screen shows.
    for (let page = 0; page < 50; page++) {
        const answer = await post<{ nodes: NodeView[]; next: string | null }>({ op: "nodes", parentId, ...(after ? { after } : {}) });
        if (!answer.data) return { error: answer.error === "offline" ? "offline" : "failed" };
        views.push(...answer.data.nodes);
        if (!answer.data.next) break;
        after = answer.data.next;
    }
    const entries = await Promise.all(views.map((node) => openEntry(parentKey, node)));
    return { entries: sortEntries(entries) };
}

export function sortEntries(entries: SealedEntry[]): SealedEntry[] {
    const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });
    return entries.sort((a, b) => (a.kind === b.kind ? collator.compare(a.name ?? "", b.name ?? "") : a.kind === "folder" ? -1 : 1));
}

/** A child folder's key, unwrapped from its parent's and checked against the writer's signature. Null when it does not open. */
export async function openFolder(session: DriveSession, entry: SealedEntry): Promise<Uint8Array | null> {
    const known = session.folderKeys.get(entry.id);
    if (known) return known;
    const parentKey = session.folderKeys.get(entry.parentId);
    if (!parentKey || entry.kind !== "folder") return null;
    const wrapped = fromText(entry.node.wrappedKey);
    const signed = await driveKeys.verifyDriveRecord(session.signPublicKey, fromText(entry.node.signature), "folder", folderRecord(entry.node, wrapped));
    if (!signed) return null;
    try {
        const key = await driveKeys.unwrapFolderKey(parentKey, wrapped, { nodeId: entry.id, parentId: entry.parentId, keyVersion: entry.node.keyVersion });
        session.folderKeys.set(entry.id, key);
        return key;
    } catch {
        return null;
    }
}

export type WriteError = "name-taken" | "locked" | "no-parent" | "held" | "not-on" | "too-big" | "too-deep" | "offline" | "failed";

function writeError(error: string | null): WriteError {
    const known: ReadonlyArray<WriteError> = ["name-taken", "no-parent", "held", "not-on", "too-big", "too-deep", "offline"];
    return known.includes(error as WriteError) ? (error as WriteError) : "failed";
}

export async function createFolder(session: DriveSession, parentId: string, name: string): Promise<{ id: string } | { error: WriteError }> {
    const parentKey = session.folderKeys.get(parentId);
    if (!parentKey) return { error: "locked" };
    const id = randomUuid();
    const folderKey = driveKeys.generateFolderKey();
    const node = { id, parentId, keyVersion: FIRST_KEY_VERSION };
    const wrapped = await driveKeys.wrapFolderKey(parentKey, folderKey, { nodeId: id, parentId, keyVersion: FIRST_KEY_VERSION });
    const [metadata, tag, signature] = await Promise.all([
        driveKeys.sealMetadata(parentKey, id, { name, modifiedAt: Date.now() }),
        driveKeys.nameTag(parentKey, name),
        driveKeys.signDriveRecord(session.signingKey, "folder", folderRecord(node, wrapped))
    ]);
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
    session.folderKeys.set(id, folderKey);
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

/**
 * Seal a file in this tab and upload it. The sealed parts collect in a Blob
 * the browser may keep on disk, then go up with a bar in the corner like any
 * other upload; the file is committed only once every byte arrived.
 */
export async function uploadFile(
    session: DriveSession,
    parentId: string,
    file: File,
    options: { signal?: AbortSignal; name?: string } = {}
): Promise<{ id: string } | { error: WriteError | "stopped" }> {
    const name = options.name ?? file.name;
    const parentKey = session.folderKeys.get(parentId);
    if (!parentKey) return { error: "locked" };
    const id = randomUuid();
    const versionId = randomUuid();
    const blobId = randomUuid();
    const contentKey = content.generateContentKey();
    try {
        const sealer = await content.createContentSealer(contentKey, { nodeId: id, versionId }, file.size, session.padding);
        const hasher = content.createManifestHasher();
        const parts: BlobPart[] = [];
        const keep = async (chunks: Uint8Array[]) => {
            for (const chunk of chunks) {
                await hasher.push(chunk);
                parts.push(chunk as Uint8Array<ArrayBuffer>);
            }
        };
        const header = sealer.header();
        await keep([header]);
        for (let at = 0; at < file.size; at += READ_STEP) {
            if (options.signal?.aborted) return { error: "stopped" };
            await keep(await sealer.push(new Uint8Array(await file.slice(at, at + READ_STEP).arrayBuffer())));
        }
        await keep(await sealer.finish());
        const sealed = new Blob(parts, { type: "application/octet-stream" });
        const manifest = await hasher.finish();
        const sent = await sendFile(`${BLOB_ROUTE}?id=${blobId}&size=${sealed.size}`, sealed, { method: "PUT", name, listed: true, signal: options.signal });
        if (sent.problem === "stopped") return { error: "stopped" };
        if (!sent.ok) return { error: sent.status === 413 ? "too-big" : sent.status === 0 ? "offline" : writeError(sent.body) };
        const wrapped = await driveKeys.wrapContentKey(parentKey, contentKey, { nodeId: id, versionId, keyVersion: FIRST_KEY_VERSION });
        const [metadata, tag, signature] = await Promise.all([
            driveKeys.sealMetadata(parentKey, id, { name, size: file.size, mimeType: file.type || undefined, modifiedAt: file.lastModified || Date.now() }),
            driveKeys.nameTag(parentKey, name),
            driveKeys.signDriveRecord(session.signingKey, "version", versionRecord({ id, versionId }, file.size, manifest, wrapped))
        ]);
        const answer = await post<{ id: string }>({
            op: "create-file",
            id,
            parentId,
            versionId,
            blobId,
            sealedSize: sealed.size,
            keyVersion: FIRST_KEY_VERSION,
            wrappedKey: toText(wrapped),
            metadata: toText(metadata),
            nameTag: toText(tag),
            signature: toText(signature)
        });
        return answer.data ? { id } : { error: writeError(answer.error) };
    } finally {
        contentKey.fill(0);
    }
}

export type OpenError = "locked" | "tampered" | "offline" | "failed";

/**
 * A file's clear bytes, opened in this tab. Every chunk is authenticated as it
 * arrives, and the whole blob is checked against the uploader's signed
 * manifest before anything is handed over, so a swapped or truncated blob is
 * refused rather than saved.
 */
export async function openFile(session: DriveSession, entry: SealedEntry, options: { signal?: AbortSignal } = {}): Promise<Blob | { error: OpenError }> {
    const parentKey = session.folderKeys.get(entry.parentId);
    const { versionId, sealedSize } = entry.node;
    if (!parentKey || entry.kind !== "file" || !versionId || sealedSize === null || entry.size === null) return { error: "locked" };
    let contentKey: Uint8Array;
    const wrapped = fromText(entry.node.wrappedKey);
    try {
        contentKey = await driveKeys.unwrapContentKey(parentKey, wrapped, { nodeId: entry.id, versionId, keyVersion: entry.node.keyVersion });
    } catch {
        return { error: "tampered" };
    }
    try {
        let response: Response;
        try {
            response = await fetch(`${BLOB_ROUTE}?node=${entry.id}`, { credentials: "same-origin", cache: "no-store", signal: options.signal });
        } catch {
            return { error: "offline" };
        }
        if (!response.ok || !response.body) return { error: "failed" };
        const hasher = content.createManifestHasher();
        const reader = response.body.getReader();
        const clear: BlobPart[] = [];
        let pending = new Uint8Array(0);
        let opener: Awaited<ReturnType<typeof content.createContentOpener>> | null = null;
        let chunk = 0;
        let seen = 0;
        const drain = async (final: boolean) => {
            if (!opener) {
                if (pending.length < content.CONTENT_HEADER_BYTES) return;
                opener = await content.createContentOpener(contentKey, { nodeId: entry.id, versionId }, pending.subarray(0, content.CONTENT_HEADER_BYTES), sealedSize);
                pending = pending.slice(content.CONTENT_HEADER_BYTES);
            }
            // Open whole sealed chunks; the short last one only once the stream ended.
            const whole = Math.floor(pending.length / content.SEALED_CHUNK_BYTES);
            const take = final ? pending.length : whole * content.SEALED_CHUNK_BYTES;
            if (take === 0) return;
            const opened = await opener.open(chunk, pending.subarray(0, take));
            chunk += Math.ceil(take / content.SEALED_CHUNK_BYTES);
            clear.push(opened as Uint8Array<ArrayBuffer>);
            pending = pending.slice(take);
        };
        try {
            for (;;) {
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
            if (options.signal?.aborted) return { error: "failed" };
            return { error: error instanceof content.ContentOpenError ? "tampered" : "failed" };
        }
        if (!opener || chunk !== (opener as { chunks: number }).chunks) return { error: "tampered" };
        const manifest = await hasher.finish();
        const signed = await driveKeys.verifyDriveRecord(
            session.signPublicKey,
            fromText(entry.node.signature),
            "version",
            versionRecord({ id: entry.id, versionId }, entry.size, manifest, wrapped)
        );
        if (!signed) return { error: "tampered" };
        // The padding is zeros past the clear size the signed record names.
        return new Blob(clear, { type: entry.mimeType ?? "application/octet-stream" }).slice(0, entry.size, entry.mimeType ?? "application/octet-stream");
    } finally {
        contentKey.fill(0);
    }
}

/** Rename in place: the name sealed again and a new tag; the node's key and record are untouched. */
export async function renameNode(session: DriveSession, entry: SealedEntry, name: string): Promise<{ id: string } | { error: WriteError }> {
    const parentKey = session.folderKeys.get(entry.parentId);
    if (!parentKey) return { error: "locked" };
    const [metadata, tag] = await Promise.all([
        driveKeys.sealMetadata(parentKey, entry.id, {
            name,
            ...(entry.size !== null ? { size: entry.size } : {}),
            ...(entry.mimeType ? { mimeType: entry.mimeType } : {}),
            modifiedAt: entry.modifiedAt ?? Date.now()
        }),
        driveKeys.nameTag(parentKey, name)
    ]);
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

/** Delete a node and, for a folder, everything in it. */
export async function deleteNode(session: DriveSession, entry: SealedEntry): Promise<true | { error: WriteError }> {
    const answer = await post<{ deleted: true }>({ op: "delete-node", id: entry.id });
    if (!answer.data) return { error: writeError(answer.error) };
    const key = session.folderKeys.get(entry.id);
    if (key) {
        key.fill(0);
        session.folderKeys.delete(entry.id);
    }
    return true;
}
