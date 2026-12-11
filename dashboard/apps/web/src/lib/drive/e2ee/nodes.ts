/**
 * The encrypted Drive tree as the server keeps it (docs/drive-e2ee-proposal.md
 * 3.1, 3.2): ids, the tree's shape, sizes and times beside envelopes it cannot
 * open. Blobs live on the account's own drive at `.polaris/e2ee/<shard>/<id>`,
 * a reserved folder no listing shows, whatever storage the drive is on.
 *
 * Every function is scoped to the account it is given; a node of somebody else
 * answers exactly as a missing one does.
 *
 * Server-only.
 */

import * as policy from "./policy";
import { prisma } from "@polaris/db";
import { NODES_PAGE } from "./schemas";
import { driveE2eeServed } from "./service";
import { POLARIS_DIR } from "@/lib/system-paths";
import type { StorageDriver } from "@polaris/storage";
import { personalDriveDriver } from "@/lib/personal-drive";
import { chunksInSealed } from "@polaris/chat-crypto/drive-content";

export const ROOT = "root";
/** How deep a folder may sit; also bounds the walk that refuses a move into a folder's own subtree. */
export const MAX_DEPTH = 256;
/** Nodes one delete may remove; a bigger folder is refused rather than half removed. */
export const DELETE_MAX = 10_000;

export const BLOB_DIR = `${POLARIS_DIR}/e2ee`;

/** Where a blob sits: sharded by the first two hex digits of its id, so no folder grows without bound. */
export function blobPath(blobId: string): string {
    return `${BLOB_DIR}/${blobId.slice(0, 2)}/${blobId}`;
}

export interface NodeRow {
    readonly id: string;
    readonly parentId: string;
    readonly kind: "folder" | "file";
    readonly keyVersion: number;
    readonly wrappedKey: Uint8Array;
    readonly metadata: Uint8Array;
    readonly signature: Uint8Array;
    readonly versionId: string | null;
    readonly sealedSize: bigint | null;
    readonly updatedAt: Date;
}

const NODE_SELECT = {
    id: true,
    parentId: true,
    kind: true,
    keyVersion: true,
    wrappedKey: true,
    metadata: true,
    signature: true,
    versionId: true,
    sealedSize: true,
    updatedAt: true
} as const;

/** Why a write into the tree is refused, or null when it may go ahead. */
export type WriteRefusal = "unavailable" | "held" | "not-on" | "no-drive-key";

/**
 * Whether this account may write into its encrypted tree now. `create` is a
 * new sealed item, which the kill switch stops; renaming, moving and deleting
 * what is already sealed keep working while held.
 */
export async function writeRefusal(userId: string, create: boolean): Promise<WriteRefusal | null> {
    const served = await driveE2eeServed();
    if (served === "off") return "unavailable";
    if (create && served === "held") return "held";
    const account = await prisma.driveE2eeAccount.findUnique({ where: { userId }, select: { state: true } });
    if (!account) return "no-drive-key";
    const state = policy.accountStateFrom(account.state);
    return state === "migrating" || state === "on" ? null : "not-on";
}

function toRow(row: { kind: string } & Omit<NodeRow, "kind">): NodeRow {
    return { ...row, kind: row.kind === "folder" ? "folder" : "file" };
}

/** One page of a folder's children, in a stable order; `after` is the last id of the page before. */
export async function listNodes(userId: string, parentId: string, after?: string): Promise<{ nodes: NodeRow[]; next: string | null }> {
    const rows = await prisma.driveE2eeNode.findMany({
        where: { userId, parentId, ...(after ? { id: { gt: after } } : {}) },
        select: NODE_SELECT,
        orderBy: { id: "asc" },
        take: NODES_PAGE + 1
    });
    const page = rows.slice(0, NODES_PAGE).map(toRow);
    return { nodes: page, next: rows.length > NODES_PAGE ? page[page.length - 1]!.id : null };
}

export async function getNode(userId: string, id: string): Promise<NodeRow | null> {
    const row = await prisma.driveE2eeNode.findFirst({ where: { id, userId }, select: NODE_SELECT });
    return row && toRow(row);
}

/** Whether `parentId` is the root or one of this account's folders. */
async function folderExists(userId: string, parentId: string): Promise<boolean> {
    if (parentId === ROOT) return true;
    return (await prisma.driveE2eeNode.count({ where: { id: parentId, userId, kind: "folder" } })) === 1;
}

/** The ids from `id` up to the root, nearest first, bounded; null when the chain is broken or too deep. */
async function ancestry(userId: string, id: string): Promise<string[] | null> {
    const chain: string[] = [];
    let at = id;
    while (at !== ROOT) {
        if (chain.length >= MAX_DEPTH || chain.includes(at)) return null;
        chain.push(at);
        const row = await prisma.driveE2eeNode.findFirst({ where: { id: at, userId }, select: { parentId: true } });
        if (!row) return null;
        at = row.parentId;
    }
    return chain;
}

const isUniqueViolation = (caught: unknown) => (caught as { code?: string } | null)?.code === "P2002";

export interface NodeInput {
    readonly id: string;
    readonly parentId: string;
    readonly keyVersion: number;
    readonly wrappedKey: Uint8Array;
    readonly metadata: Uint8Array;
    readonly nameTag: Uint8Array;
    readonly signature: Uint8Array;
}

export type CreateResult = "created" | "exists" | "name-taken" | "no-parent" | "too-deep" | "no-blob" | "blob-taken";

export async function createFolder(userId: string, input: NodeInput): Promise<CreateResult> {
    return insertNode(userId, { ...input, kind: "folder" });
}

/** Commit an uploaded blob as a file: the blob must be on the drive, at exactly the size declared, and nobody else's. */
export async function createFile(userId: string, input: NodeInput & { versionId: string; blobId: string; sealedSize: number }): Promise<CreateResult> {
    if (chunksInSealed(input.sealedSize) === null) return "no-blob";
    // The same commit sent again after its answer was lost.
    if ((await prisma.driveE2eeNode.count({ where: { id: input.id, userId, blobId: input.blobId } })) > 0) return "exists";
    if ((await prisma.driveE2eeNode.count({ where: { blobId: input.blobId } })) > 0) return "blob-taken";
    const size = await blobSize(userId, input.blobId);
    if (size !== input.sealedSize) return "no-blob";
    const result = await insertNode(userId, { ...input, kind: "file", sealedSize: BigInt(input.sealedSize) });
    // A blob that will never be committed is opaque bytes taking space: gone now, not at a sweep.
    if (result !== "created" && result !== "exists") await removeBlobs(userId, [input.blobId]);
    return result;
}

async function insertNode(
    userId: string,
    input: NodeInput & { kind: "folder" | "file"; versionId?: string; blobId?: string; sealedSize?: bigint }
): Promise<CreateResult> {
    if (!(await folderExists(userId, input.parentId))) return "no-parent";
    if (input.parentId !== ROOT) {
        const chain = await ancestry(userId, input.parentId);
        if (!chain) return "no-parent";
        if (chain.length >= MAX_DEPTH) return "too-deep";
    }
    try {
        await prisma.driveE2eeNode.create({ data: { userId, ...input } });
        return "created";
    } catch (caught) {
        if (!isUniqueViolation(caught)) throw caught;
        // The id or the name: an id retried after a lost answer is not a clash of names.
        return (await prisma.driveE2eeNode.count({ where: { id: input.id } })) > 0 ? "exists" : "name-taken";
    }
}

export type UpdateResult = "updated" | "not-found" | "name-taken" | "no-parent" | "cycle";

/**
 * Rename or move: the name is sealed again under the (new) parent's key and
 * the node's key rewrapped under it. A folder cannot move into its own subtree.
 */
export async function updateNode(userId: string, input: NodeInput): Promise<UpdateResult> {
    const node = await prisma.driveE2eeNode.findFirst({ where: { id: input.id, userId }, select: { parentId: true } });
    if (!node) return "not-found";
    if (input.parentId !== node.parentId) {
        if (input.parentId === input.id || !(await folderExists(userId, input.parentId))) return "no-parent";
        if (input.parentId !== ROOT) {
            const chain = await ancestry(userId, input.parentId);
            if (!chain) return "no-parent";
            if (chain.includes(input.id)) return "cycle";
        }
    }
    try {
        const moved = await prisma.driveE2eeNode.updateMany({
            where: { id: input.id, userId },
            data: { parentId: input.parentId, keyVersion: input.keyVersion, wrappedKey: input.wrappedKey, metadata: input.metadata, nameTag: input.nameTag, signature: input.signature }
        });
        return moved.count === 1 ? "updated" : "not-found";
    } catch (caught) {
        if (isUniqueViolation(caught)) return "name-taken";
        throw caught;
    }
}

export type DeleteResult = "deleted" | "not-found" | "too-big";

/**
 * Delete a node and everything under it. The rows go first, in one
 * transaction, then their blobs: a blob left behind by a failed removal is
 * unreadable bytes nothing points at, while a row whose blob went first would
 * be a file that no longer opens.
 */
export async function deleteNode(userId: string, id: string): Promise<DeleteResult> {
    const root = await prisma.driveE2eeNode.findFirst({ where: { id, userId }, select: { id: true, kind: true, blobId: true } });
    if (!root) return "not-found";
    const ids = [root.id];
    const blobs = root.blobId ? [root.blobId] : [];
    let frontier = root.kind === "folder" ? [root.id] : [];
    while (frontier.length > 0) {
        const children = await prisma.driveE2eeNode.findMany({
            where: { userId, parentId: { in: frontier } },
            select: { id: true, kind: true, blobId: true },
            take: DELETE_MAX + 1 - ids.length
        });
        for (const child of children) {
            ids.push(child.id);
            if (child.blobId) blobs.push(child.blobId);
        }
        if (ids.length > DELETE_MAX) return "too-big";
        frontier = children.filter((child) => child.kind === "folder").map((child) => child.id);
    }
    await prisma.driveE2eeNode.deleteMany({ where: { userId, id: { in: ids } } });
    if (blobs.length > 0) await removeBlobs(userId, blobs);
    return "deleted";
}

/** Run `work` against this account's drive and give the session back after. */
async function withDrive<T>(userId: string, work: (driver: StorageDriver) => Promise<T>): Promise<T> {
    const driver = await personalDriveDriver(userId);
    try {
        return await work(driver);
    } finally {
        await driver.dispose();
    }
}

async function blobSize(userId: string, blobId: string): Promise<number | null> {
    return withDrive(userId, async (driver) => {
        try {
            const stat = await driver.stat(blobPath(blobId));
            return stat.kind === "file" ? Number(stat.size) : null;
        } catch {
            return null;
        }
    });
}

async function removeBlobs(userId: string, blobIds: ReadonlyArray<string>): Promise<void> {
    await withDrive(userId, async (driver) => {
        for (const blobId of blobIds) {
            try {
                await driver.delete(blobPath(blobId), { recursive: false });
            } catch (error) {
                // Opaque bytes nothing points at any more; logged, never shown.
                console.error("drive e2ee: blob left behind:", blobId, error);
            }
        }
    });
}

export type BlobWriteResult = "written" | "exists" | "too-big" | "short";

/**
 * Write one sealed blob from the request body, never over one already there,
 * and never more bytes than declared. A body that ends short or runs long
 * leaves nothing behind.
 */
export async function writeBlob(userId: string, blobId: string, declared: number, body: ReadableStream<Uint8Array>): Promise<BlobWriteResult> {
    if ((await prisma.driveE2eeNode.count({ where: { blobId } })) > 0) return "exists";
    return withDrive(userId, async (driver) => {
        const path = blobPath(blobId);
        const already = await driver.stat(path).then(
            () => true,
            () => false
        );
        if (already) return "exists";
        await driver.mkdir(`${BLOB_DIR}/${blobId.slice(0, 2)}`);
        let seen = 0;
        let over = false;
        const counted = body.pipeThrough(
            new TransformStream<Uint8Array, Uint8Array>({
                transform(chunk, controller) {
                    seen += chunk.byteLength;
                    if (seen > declared) {
                        over = true;
                        controller.error(new RangeError("More bytes than declared"));
                        return;
                    }
                    controller.enqueue(chunk);
                }
            })
        );
        try {
            await driver.writeStream(path, counted, { size: BigInt(declared) });
        } catch (error) {
            await driver.delete(path, { recursive: false }).catch(() => undefined);
            if (over) return "too-big";
            throw error;
        }
        if (seen !== declared) {
            await driver.delete(path, { recursive: false }).catch(() => undefined);
            return "short";
        }
        return "written";
    });
}

/**
 * A file node's blob, whole or a byte range of it. The caller owns the driver
 * once it has the stream and gives it back when the response ends.
 */
export async function openBlob(
    userId: string,
    nodeId: string,
    range: { start: number; end: number } | null
): Promise<{ stream: ReadableStream<Uint8Array>; size: number; start: number; end: number; ranged: boolean; driver: StorageDriver } | null> {
    const node = await prisma.driveE2eeNode.findFirst({ where: { id: nodeId, userId, kind: "file" }, select: { blobId: true, sealedSize: true } });
    if (!node?.blobId || node.sealedSize === null) return null;
    const size = Number(node.sealedSize);
    const driver = await personalDriveDriver(userId);
    try {
        if (range && driver.capabilities.randomRead) {
            const end = Math.min(range.end, size - 1);
            if (range.start > end) throw new RangeError("Range outside the blob");
            const stream = await driver.readStream(blobPath(node.blobId), { start: range.start, end });
            return { stream, size, start: range.start, end, ranged: true, driver };
        }
        const stream = await driver.readStream(blobPath(node.blobId));
        // A source with no ranged read (SMB) answers the whole blob; the caller skips to its range.
        return { stream, size, start: 0, end: size - 1, ranged: false, driver };
    } catch (error) {
        await driver.dispose();
        throw error;
    }
}
