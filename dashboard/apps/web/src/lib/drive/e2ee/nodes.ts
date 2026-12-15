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
import type { StatEntry, StorageDriver } from "@polaris/storage";
import type { UploadRefusal } from "@/lib/drive/limits";
import { recordItemCreator } from "@/lib/drive-meta-service";
import { forgetItemSizes, reserveUpload } from "@/lib/drive/limits-service";
import { personalDriveDriver, personalDriveId } from "@/lib/personal-drive";
import { chunksInSealed, MANIFEST_BLOCK_BYTES } from "@polaris/chat-crypto/drive-content";

export const ROOT = "root";
/** How deep a folder may sit; also bounds the walk that refuses a move into a folder's own subtree. */
export const MAX_DEPTH = 256;
/** Nodes one delete may remove; a bigger folder is refused rather than half removed. */
export const DELETE_MAX = 10_000;

export const BLOB_DIR = `${POLARIS_DIR}/e2ee`;
/**
 * Blocks of an upload still under way, one folder per blob id. Blob shards are
 * two hex digits, so this name never meets one.
 */
export const PARTS_DIR = `${BLOB_DIR}/parts`;
/** Blocks of an upload nobody came back to are removed after this long. */
export const PARTS_KEPT_MS = 7 * 24 * 60 * 60 * 1000;
/**
 * A blob no node names is removed once it is this old: well past the moment
 * between a blob landing and its commit, so a file being committed is never
 * taken for one left behind by a failed removal.
 */
export const ORPHAN_KEPT_MS = 24 * 60 * 60 * 1000;
/** Blob entries one sweep reads, and the most it removes: bounded, so a run never holds an upload up for long. */
export const ORPHAN_SCAN_MAX = 500;
export const ORPHAN_REMOVE_MAX = 100;
/** A blob being joined from its blocks is written under its name and this, then renamed into place. */
const JOINING = ".joining-";
const BLOB_NAME = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SHARD_NAME = /^[0-9a-f]{2}$/i;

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
    const account = await prisma.driveE2eeAccount.findUnique({
        where: { userId },
        select: { state: true }
    });
    if (!account) return "no-drive-key";
    const state = policy.accountStateFrom(account.state);
    return state === "migrating" || state === "on" ? null : "not-on";
}

function toRow(row: { kind: string } & Omit<NodeRow, "kind">): NodeRow {
    return { ...row, kind: row.kind === "folder" ? "folder" : "file" };
}

/** One page of a folder's children, in a stable order; `after` is the last id of the page before. */
export async function listNodes(
    userId: string,
    parentId: string,
    after?: string
): Promise<{ nodes: NodeRow[]; next: string | null }> {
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
    const row = await prisma.driveE2eeNode.findFirst({
        where: { id, userId },
        select: NODE_SELECT
    });
    return row && toRow(row);
}

/**
 * Tree changes of one account waiting in this process, one at a time, so a
 * folder uploaded in parallel waits here for its turn at the lock instead of
 * each request holding a pooled connection while it waits in the database.
 */
const treeQueue = new Map<string, Promise<void>>();
const TREE_MAX_WAIT = 10_000;
const TREE_TIMEOUT = 15_000;
/** A delete walks and removes up to `DELETE_MAX` rows in its one transaction. */
const TREE_DELETE_TIMEOUT = 120_000;

/** The client a tree change reads and writes through: the transaction holding the account's tree lock. */
type TreeClient = Pick<typeof prisma, "driveE2eeNode" | "$executeRaw">;

/**
 * Run a change to the shape of an account's tree under a transaction lock on
 * the account, so the checks it makes (the parent is a folder, a move makes
 * no cycle, every child of a deleted folder is found) still hold when it
 * writes. Without it two devices moving two folders into each other at once
 * each saw no cycle and both landed, cutting both off from the root, and a
 * folder made inside one being deleted was left with no parent.
 */
async function withTree<T>(
    userId: string,
    work: (tx: TreeClient) => Promise<T>,
    timeout = TREE_TIMEOUT
): Promise<T> {
    const before = treeQueue.get(userId) ?? Promise.resolve();
    const run = before.then(() =>
        prisma.$transaction(
            async (tx) => {
                await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`polaris.drive.e2ee.tree:${userId}`}))`;
                return work(tx);
            },
            { maxWait: TREE_MAX_WAIT, timeout }
        )
    );
    const tail = run.then(
        () => undefined,
        () => undefined
    );
    treeQueue.set(userId, tail);
    try {
        return await run;
    } finally {
        if (treeQueue.get(userId) === tail) treeQueue.delete(userId);
    }
}

/** Whether `parentId` is the root or one of this account's folders. */
async function folderExists(db: TreeClient, userId: string, parentId: string): Promise<boolean> {
    if (parentId === ROOT) return true;
    return (
        (await db.driveE2eeNode.count({ where: { id: parentId, userId, kind: "folder" } })) ===
        1
    );
}

/** The ids from `id` up to the root, nearest first, bounded; null when the chain is broken or too deep. */
async function ancestry(db: TreeClient, userId: string, id: string): Promise<string[] | null> {
    const chain: string[] = [];
    let at = id;
    while (at !== ROOT) {
        if (chain.length >= MAX_DEPTH || chain.includes(at)) return null;
        chain.push(at);
        const row = await db.driveE2eeNode.findFirst({
            where: { id: at, userId },
            select: { parentId: true }
        });
        if (!row) return null;
        at = row.parentId;
    }
    return chain;
}

const isUniqueViolation = (caught: unknown) =>
    (caught as { code?: string } | null)?.code === "P2002";

export interface NodeInput {
    readonly id: string;
    readonly parentId: string;
    readonly keyVersion: number;
    readonly wrappedKey: Uint8Array;
    readonly metadata: Uint8Array;
    readonly nameTag: Uint8Array;
    readonly signature: Uint8Array;
}

export type CreateResult =
    "created" | "exists" | "name-taken" | "no-parent" | "too-deep" | "no-blob" | "blob-taken";

export async function createFolder(userId: string, input: NodeInput): Promise<CreateResult> {
    return insertNode(userId, { ...input, kind: "folder" });
}

/** Commit an uploaded blob as a file: the blob must be on the drive, at exactly the size declared, and nobody else's. */
export async function createFile(
    userId: string,
    input: NodeInput & { versionId: string; blobId: string; sealedSize: number }
): Promise<CreateResult> {
    if (chunksInSealed(input.sealedSize) === null) return "no-blob";
    // The same commit sent again after its answer was lost.
    if (
        (await prisma.driveE2eeNode.count({
            where: { id: input.id, userId, blobId: input.blobId }
        })) > 0
    )
        return "exists";
    if ((await prisma.driveE2eeNode.count({ where: { blobId: input.blobId } })) > 0)
        return "blob-taken";
    const key = assemblyKey(userId, input.blobId);
    committing.add(key);
    try {
        const joining = assembling.get(key);
        let size = joining ? null : await blobSize(userId, input.blobId);
        // Sent in 4 MiB blocks: joined into one blob now that every block is in.
        // A blob of the wrong size (a join cut short) is joined again from its blocks.
        if (size !== input.sealedSize && (await joinBlocks(userId, input.blobId, input.sealedSize)))
            size = input.sealedSize;
        if (size !== input.sealedSize) return "no-blob";
        const result = await insertNode(
            userId,
            { ...input, kind: "file", sealedSize: BigInt(input.sealedSize) },
            input.blobId
        );
        // A blob that will never be committed is opaque bytes taking space: gone now, not at a sweep.
        if (result !== "created" && result !== "exists")
            await removeBlobs(userId, [input.blobId]).catch((error: unknown) =>
                console.error("drive e2ee: blob left behind:", input.blobId, error)
            );
        return result;
    } finally {
        committing.delete(key);
    }
}

/**
 * Insert a node. A file's commit takes a transaction lock on its blob id and
 * checks again under it that no node names the blob, so two commits of one
 * blob cannot both land.
 */
async function insertNode(
    userId: string,
    input: NodeInput & {
        kind: "folder" | "file";
        versionId?: string;
        blobId?: string;
        sealedSize?: bigint;
    },
    lockBlob?: string
): Promise<CreateResult> {
    try {
        return await withTree(userId, async (tx): Promise<CreateResult> => {
            if (!(await folderExists(tx, userId, input.parentId))) return "no-parent";
            if (input.parentId !== ROOT) {
                const chain = await ancestry(tx, userId, input.parentId);
                if (!chain) return "no-parent";
                if (chain.length >= MAX_DEPTH) return "too-deep";
            }
            if (lockBlob) {
                await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`polaris.drive.e2ee.blob:${lockBlob}`}))`;
                if ((await tx.driveE2eeNode.count({ where: { blobId: lockBlob } })) > 0) return "blob-taken";
            }
            await tx.driveE2eeNode.create({ data: { userId, ...input } });
            return "created";
        });
    } catch (caught) {
        if (!isUniqueViolation(caught)) throw caught;
        // The id or the name: an id retried after a lost answer is not a clash of names.
        return (await prisma.driveE2eeNode.count({ where: { id: input.id } })) > 0
            ? "exists"
            : "name-taken";
    }
}

export type UpdateResult = "updated" | "not-found" | "name-taken" | "no-parent" | "cycle";

/**
 * Rename or move: the name is sealed again under the (new) parent's key and
 * the node's key rewrapped under it. A folder cannot move into its own subtree.
 */
export async function updateNode(userId: string, input: NodeInput): Promise<UpdateResult> {
    try {
        return await withTree(userId, async (tx): Promise<UpdateResult> => {
            const node = await tx.driveE2eeNode.findFirst({
                where: { id: input.id, userId },
                select: { parentId: true }
            });
            if (!node) return "not-found";
            if (input.parentId !== node.parentId) {
                if (input.parentId === input.id || !(await folderExists(tx, userId, input.parentId)))
                    return "no-parent";
                if (input.parentId !== ROOT) {
                    const chain = await ancestry(tx, userId, input.parentId);
                    if (!chain) return "no-parent";
                    if (chain.includes(input.id)) return "cycle";
                }
            }
            const moved = await tx.driveE2eeNode.updateMany({
                where: { id: input.id, userId },
                data: {
                    parentId: input.parentId,
                    keyVersion: input.keyVersion,
                    wrappedKey: input.wrappedKey,
                    metadata: input.metadata,
                    nameTag: input.nameTag,
                    signature: input.signature
                }
            });
            return moved.count === 1 ? "updated" : "not-found";
        });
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
    const blobs: string[] = [];
    const removed = await withTree(userId, async (tx): Promise<DeleteResult> => {
        const root = await tx.driveE2eeNode.findFirst({
            where: { id, userId },
            select: { id: true, kind: true, blobId: true }
        });
        if (!root) return "not-found";
        const ids = [root.id];
        if (root.blobId) blobs.push(root.blobId);
        let frontier = root.kind === "folder" ? [root.id] : [];
        while (frontier.length > 0) {
            const children = await tx.driveE2eeNode.findMany({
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
        await tx.driveE2eeNode.deleteMany({ where: { userId, id: { in: ids } } });
        return "deleted";
    }, TREE_DELETE_TIMEOUT);
    if (removed !== "deleted") return removed;
    // The rows are gone, so the delete happened: a storage that fails to take
    // the blobs now leaves them to the orphan sweep, never to the answer.
    if (blobs.length > 0)
        await removeBlobs(userId, blobs).catch((error: unknown) =>
            console.error("drive e2ee: blobs left behind for the sweep:", blobs.length, error)
        );
    return "deleted";
}

/**
 * Folders made on an account's drive, one at a time per account in this
 * process. A storage that looks a name up before it creates it (Google
 * Drive) would otherwise make one folder per racing request, and the blocks
 * of one upload would land in different folders of the same name.
 */
const making = new Map<string, Promise<void>>();

async function ensureDir(userId: string, driver: StorageDriver, path: string): Promise<void> {
    const before = making.get(userId) ?? Promise.resolve();
    const run = before.then(() => driver.mkdir(path));
    const tail = run.catch(() => undefined);
    making.set(userId, tail);
    try {
        await run;
    } finally {
        if (making.get(userId) === tail) making.delete(userId);
    }
}

/** Keep a file's sealed thumbnail. Replaces one already there: the newest device's preview wins. */
export async function setThumbnail(
    userId: string,
    id: string,
    thumbnail: Uint8Array
): Promise<boolean> {
    const updated = await prisma.driveE2eeNode.updateMany({
        where: { id, userId, kind: "file" },
        data: { thumbnail }
    });
    return updated.count === 1;
}

/** The sealed thumbnails of these files that have one, by id. */
export async function thumbnails(
    userId: string,
    ids: ReadonlyArray<string>
): Promise<Map<string, Uint8Array>> {
    const rows = await prisma.driveE2eeNode.findMany({
        where: { userId, id: { in: [...ids] }, kind: "file", thumbnail: { not: null } },
        select: { id: true, thumbnail: true },
        take: ids.length
    });
    return new Map(
        rows.flatMap((row) => (row.thumbnail ? [[row.id, row.thumbnail] as const] : []))
    );
}

/** Run `work` against this account's drive and give the session back after. */
async function withDrive<T>(
    userId: string,
    work: (driver: StorageDriver) => Promise<T>
): Promise<T> {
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
                await forgetSizes(userId, blobPath(blobId));
            } catch (error) {
                // Opaque bytes nothing points at any more; logged, never shown.
                console.error("drive e2ee: blob left behind:", blobId, error);
            }
        }
    });
}

export type BlobWriteResult = "written" | "exists" | "too-big" | "short" | UploadRefusal;

/** Count `bytes` at `path` against this account's Drive storage. */
async function recordSize(userId: string, path: string, bytes: number): Promise<void> {
    await recordItemCreator(personalDriveId(userId), path, userId, bytes).catch((error: unknown) =>
        console.error("drive e2ee: size not recorded:", path, error)
    );
}

/** Stop counting what was at `path`, and everything under it. */
async function forgetSizes(userId: string, path: string): Promise<void> {
    await forgetItemSizes(personalDriveId(userId), path).catch(() => undefined);
}

/**
 * Hold a write of `bytes` to the account's Drive limits, then count what
 * landed. `fileBytes` is the whole sealed file `bytes` is part of, which is
 * what the per-file cap is held to.
 */
async function withinLimits(
    userId: string,
    path: string,
    bytes: number,
    fileBytes: number,
    write: () => Promise<BlobWriteResult>
): Promise<BlobWriteResult> {
    const reservation = await reserveUpload(userId, {
        declared: bytes,
        writtenBefore: fileBytes - bytes
    });
    if (reservation.refused) return reservation.reason ?? "fileTooLarge";
    try {
        const result = await write();
        if (result === "written") await recordSize(userId, path, bytes);
        return result;
    } finally {
        await reservation.release();
    }
}

/** Write `body` to `path`, never more bytes than declared; a body that ends short or runs long leaves nothing behind. */
async function writeCounted(
    driver: StorageDriver,
    path: string,
    declared: number,
    body: ReadableStream<Uint8Array>
): Promise<BlobWriteResult> {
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
}

const exists = (driver: StorageDriver, path: string) =>
    driver.stat(path).then(
        () => true,
        () => false
    );

/**
 * Write one sealed blob from the request body, never over one already there,
 * and never more bytes than declared. A body that ends short or runs long
 * leaves nothing behind.
 */
export async function writeBlob(
    userId: string,
    blobId: string,
    declared: number,
    body: ReadableStream<Uint8Array>
): Promise<BlobWriteResult> {
    if ((await prisma.driveE2eeNode.count({ where: { blobId } })) > 0) return "exists";
    return withDrive(userId, async (driver) => {
        const path = blobPath(blobId);
        if (await exists(driver, path)) return "exists";
        return withinLimits(userId, path, declared, declared, async () => {
            await ensureDir(userId, driver, `${BLOB_DIR}/${blobId.slice(0, 2)}`);
            return writeCounted(driver, path, declared, body);
        });
    });
}

/** Blocks a sealed blob of `size` bytes is sent in. */
export function blockCount(size: number): number {
    return Math.ceil(size / MANIFEST_BLOCK_BYTES);
}

/** Bytes block `index` of a blob of `size` bytes holds; null for a block past the end. */
export function blockBytes(size: number, index: number): number | null {
    if (!Number.isSafeInteger(index) || index < 0 || index >= blockCount(size)) return null;
    return Math.min(MANIFEST_BLOCK_BYTES, size - index * MANIFEST_BLOCK_BYTES);
}

/** Every entry of a folder, across all of its pages, or null where there is no such folder. */
async function listOf(
    driver: StorageDriver,
    path: string
): Promise<{ entries: StatEntry[] } | null> {
    const entries: StatEntry[] = [];
    let cursor: string | undefined;
    try {
        do {
            const page = await driver.list(path, cursor ? { cursor } : undefined);
            entries.push(...page.entries);
            cursor = page.nextCursor;
        } while (cursor);
    } catch {
        return null;
    }
    return { entries };
}

const partsPath = (blobId: string) => `${PARTS_DIR}/${blobId}`;
const partPath = (blobId: string, index: number) => `${partsPath(blobId)}/${index}`;

export type BlockWriteResult = BlobWriteResult | "invalid";

/**
 * Write one 4 MiB block of a blob being uploaded (3.3: blocks upload in
 * parallel and resume per block). A block already there at its size answers
 * "exists", so a retry after a lost answer costs nothing; one that ended short
 * leaves nothing, so the retry writes it whole.
 */
export async function writeBlock(
    userId: string,
    blobId: string,
    declared: number,
    index: number,
    body: ReadableStream<Uint8Array>
): Promise<BlockWriteResult> {
    const expected = blockBytes(declared, index);
    if (expected === null) return "invalid";
    if ((await prisma.driveE2eeNode.count({ where: { blobId } })) > 0) return "exists";
    return withDrive(userId, async (driver) => {
        if (await exists(driver, blobPath(blobId))) return "exists";
        const path = partPath(blobId, index);
        const already = await driver.stat(path).catch(() => null);
        if (already?.kind === "file" && Number(already.size) === expected) return "exists";
        if (already) {
            await driver.delete(path, { recursive: false }).catch(() => undefined);
            await forgetSizes(userId, path);
        }
        if (index === 0) {
            await sweepStaleParts(driver, userId, blobId);
            await sweepOrphanBlobs(driver, userId).catch((error: unknown) =>
                console.error("drive e2ee: orphaned blob sweep failed:", error)
            );
        }
        return withinLimits(userId, path, expected, declared, async () => {
            await ensureDir(userId, driver, partsPath(blobId));
            return writeCounted(driver, path, expected, body);
        });
    });
}

/** Which blocks of an upload are already in at their full size: what a resumed upload skips. */
export async function blocksPresent(
    userId: string,
    blobId: string,
    declared: number
): Promise<number[]> {
    return withDrive(userId, (driver) => presentIn(driver, blobId, declared));
}

async function presentIn(
    driver: StorageDriver,
    blobId: string,
    declared: number
): Promise<number[]> {
    const listed = await listOf(driver, partsPath(blobId));
    if (!listed) return [];
    return listed.entries
        .flatMap((entry) => {
            const index = /^\d+$/.test(entry.name) ? Number(entry.name) : -1;
            return entry.kind === "file" && blockBytes(declared, index) === Number(entry.size)
                ? [index]
                : [];
        })
        .sort((a, b) => a - b);
}

/** Forget an upload that was stopped: its blocks are opaque bytes nothing will commit. */
export async function dropParts(userId: string, blobId: string): Promise<void> {
    await assembling.get(assemblyKey(userId, blobId))?.catch(() => false);
    await withDrive(userId, (driver) =>
        driver.delete(partsPath(blobId), { recursive: true }).catch(() => undefined)
    );
    await forgetSizes(userId, partsPath(blobId));
}

/** Joins running in this process, by account and blob: a commit sent again waits on the first, and a drop waits for it to end. */
const assembling = new Map<string, Promise<boolean>>();
const assemblyKey = (userId: string, blobId: string) => `${userId}/${blobId}`;
/** Commits under way in this process: their blob is not yet named by a node, and the orphan sweep leaves it alone. */
const committing = new Set<string>();

function joinBlocks(userId: string, blobId: string, declared: number): Promise<boolean> {
    const key = assemblyKey(userId, blobId);
    const running = assembling.get(key);
    if (running) return running;
    const job = withDrive(userId, (driver) =>
        assembleBlob(driver, userId, blobId, declared)
    ).finally(() => assembling.delete(key));
    assembling.set(key, job);
    return job;
}

/**
 * Join an upload's blocks into its blob, in order, then remove them. False
 * while any block is missing or the wrong size. A blob already there at the
 * declared size is the join done; one of another size is what a join cut
 * short leaves, and is replaced by joining the blocks again. Where the
 * storage renames, the join is written under a temporary name and renamed
 * into place, so the blob's own name only ever holds a whole join.
 */
async function assembleBlob(
    driver: StorageDriver,
    userId: string,
    blobId: string,
    declared: number
): Promise<boolean> {
    const count = blockCount(declared);
    const path = blobPath(blobId);
    const already = await driver.stat(path).catch(() => null);
    if (already?.kind === "file" && Number(already.size) === declared) {
        await driver.delete(partsPath(blobId), { recursive: true }).catch(() => undefined);
        await recordSize(userId, path, declared);
        await forgetSizes(userId, partsPath(blobId));
        return true;
    }
    const present = await presentIn(driver, blobId, declared);
    if (present.length !== count || present.some((index, at) => index !== at)) return false;
    if (already) await driver.delete(path, { recursive: false });
    let next = 0;
    let reader: ReadableStreamDefaultReader<Uint8Array> | null = null;
    const joined = new ReadableStream<Uint8Array>({
        async pull(controller) {
            for (;;) {
                if (!reader) {
                    if (next === count) {
                        controller.close();
                        return;
                    }
                    reader = (await driver.readStream(partPath(blobId, next++))).getReader();
                }
                const read = await reader.read();
                if (!read.done) {
                    controller.enqueue(read.value);
                    return;
                }
                reader = null;
            }
        },
        async cancel() {
            await reader?.cancel();
        }
    });
    await ensureDir(userId, driver, `${BLOB_DIR}/${blobId.slice(0, 2)}`);
    if (driver.capabilities.move) {
        const temporary = `${path}${JOINING}${crypto.randomUUID()}`;
        if ((await writeCounted(driver, temporary, declared, joined)) !== "written") return false;
        try {
            await driver.move(temporary, path);
        } catch (error) {
            await driver.delete(temporary, { recursive: false }).catch(() => undefined);
            throw error;
        }
    } else if ((await writeCounted(driver, path, declared, joined)) !== "written") return false;
    await recordSize(userId, path, declared);
    await driver
        .delete(partsPath(blobId), { recursive: true })
        .catch((error: unknown) =>
            console.error("drive e2ee: upload blocks left behind:", blobId, error)
        );
    await forgetSizes(userId, partsPath(blobId));
    return true;
}

/**
 * Uploads abandoned for a week: removed when the next one starts, so they
 * never pile up. Judged by the newest block written, since a folder's own
 * time is not kept by every storage (S3 and Dropbox list it as 1970).
 */
async function sweepStaleParts(
    driver: StorageDriver,
    userId: string,
    current: string
): Promise<void> {
    const listed = await listOf(driver, PARTS_DIR);
    const cutoff = Date.now() - PARTS_KEPT_MS;
    for (const entry of listed?.entries ?? []) {
        if (
            entry.kind !== "dir" ||
            entry.name === current ||
            assembling.has(assemblyKey(userId, entry.name))
        )
            continue;
        const parts = await listOf(driver, partsPath(entry.name));
        if (!parts) continue;
        const newest = parts.entries.reduce(
            (latest, part) => Math.max(latest, part.modifiedAt.getTime()),
            entry.modifiedAt.getTime()
        );
        if (newest < cutoff) {
            await driver.delete(partsPath(entry.name), { recursive: true }).catch(() => undefined);
            await forgetSizes(userId, partsPath(entry.name));
        }
    }
}
/**
 * Blobs no node names any more - left behind by a delete whose storage
 * failed, or a join that never committed - removed once they are a day old.
 * Run when an upload starts, like the blocks' sweep above, and bounded per
 * run: it reads at most `ORPHAN_SCAN_MAX` entries, starting from another
 * shard each time, and removes at most `ORPHAN_REMOVE_MAX`. An entry whose
 * storage lists no real time (1970) is never taken for old.
 */
const sweepFrom = new Map<string, number>();

export async function sweepOrphanBlobs(driver: StorageDriver, userId: string): Promise<number> {
    const listed = await listOf(driver, BLOB_DIR);
    const shards = (listed?.entries ?? [])
        .filter((entry) => entry.kind === "dir" && SHARD_NAME.test(entry.name))
        .map((entry) => entry.name)
        .sort();
    if (shards.length === 0) return 0;
    const start = (sweepFrom.get(userId) ?? 0) % shards.length;
    const cutoff = Date.now() - ORPHAN_KEPT_MS;
    const old: { name: string; path: string }[] = [];
    let read = 0;
    let at = start;
    for (let step = 0; step < shards.length && read < ORPHAN_SCAN_MAX; step++) {
        at = (start + step) % shards.length;
        const inside = await listOf(driver, `${BLOB_DIR}/${shards[at]}`);
        for (const entry of inside?.entries ?? []) {
            if (++read > ORPHAN_SCAN_MAX) break;
            const time = entry.modifiedAt.getTime();
            if (entry.kind === "file" && time > 0 && time < cutoff)
                old.push({ name: entry.name, path: `${BLOB_DIR}/${shards[at]}/${entry.name}` });
        }
    }
    sweepFrom.set(userId, at + 1);
    const ids = [
        ...new Set(
            old.flatMap((entry) => (BLOB_NAME.test(entry.name) ? [entry.name.toLowerCase()] : []))
        )
    ];
    const named = new Set(
        ids.length === 0
            ? []
            : (
                  await prisma.driveE2eeNode.findMany({
                      // Both spellings: a node stored before ids were lowercased may name its blob in capitals.
                      where: { blobId: { in: [...ids, ...ids.map((id) => id.toUpperCase())] } },
                      select: { blobId: true }
                  })
              ).flatMap((row) => (row.blobId ? [row.blobId.toLowerCase()] : []))
    );
    let removed = 0;
    for (const entry of old) {
        if (removed >= ORPHAN_REMOVE_MAX) break;
        const id = entry.name.slice(0, 36).toLowerCase();
        const temporary = entry.name.includes(JOINING) && BLOB_NAME.test(entry.name.slice(0, 36));
        if (!temporary && !BLOB_NAME.test(entry.name)) continue;
        if (!temporary && named.has(id)) continue;
        if (assembling.has(assemblyKey(userId, id)) || committing.has(assemblyKey(userId, id)))
            continue;
        try {
            await driver.delete(entry.path, { recursive: false });
            await forgetSizes(userId, entry.path);
            removed++;
        } catch (error) {
            console.error("drive e2ee: orphaned blob not removed:", id, error);
        }
    }
    return removed;
}

/**
 * A file node's blob, whole or a byte range of it. The caller owns the driver
 * once it has the stream and gives it back when the response ends.
 */
export async function openBlob(
    userId: string,
    nodeId: string,
    range: { start: number; end: number } | null
): Promise<{
    stream: ReadableStream<Uint8Array>;
    size: number;
    start: number;
    end: number;
    ranged: boolean;
    driver: StorageDriver;
} | null> {
    const node = await prisma.driveE2eeNode.findFirst({
        where: { id: nodeId, userId, kind: "file" },
        select: { blobId: true, sealedSize: true }
    });
    if (!node?.blobId || node.sealedSize === null) return null;
    const size = Number(node.sealedSize);
    const driver = await personalDriveDriver(userId);
    try {
        if (range && driver.capabilities.randomRead) {
            const end = Math.min(range.end, size - 1);
            if (range.start > end) throw new RangeError("Range outside the blob");
            const stream = await driver.readStream(blobPath(node.blobId), {
                start: range.start,
                end
            });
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
