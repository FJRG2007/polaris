/**
 * Polaris-managed recycle bin. "Move to Trash" relocates an item into a hidden
 * trash folder on the same connection and records where it came from, so it can
 * be listed, restored to its original location, or permanently deleted. This is
 * backend-agnostic (it just uses the driver's move/delete), so it works for any
 * NAS or server. UniFi UNAS keeps its own trash; that can be reused later without
 * changing these call sites.
 */

import { forgetItemSizes, moveItemSizes } from "@/lib/drive/limits-service";
import { prisma } from "@polaris/db";
import { randomBytes } from "node:crypto";
import { getDriver } from "@/lib/storage-service";
import { baseName, normalizeRelPath } from "@polaris/core";
import { POLARIS_DIR, TRASH_DIR } from "@/lib/system-paths";
import { readDrivePreferences } from "@/lib/drive-preferences";
import { invalidateFolderSizes, invalidateFolderSizesMany } from "@/lib/drive-folder-size";

export { TRASH_DIR };

type Driver = Awaited<ReturnType<typeof getDriver>>;

/** Whether a path exists on a driver. */
async function exists(driver: Driver, path: string): Promise<boolean> {
    try {
        await driver.stat(path);
        return true;
    } catch {
        return false;
    }
}

/** A non-colliding restore destination (appends "-restored" as needed). */
async function freeDestination(driver: Driver, path: string): Promise<string> {
    if (!(await exists(driver, path))) return path;
    const slash = path.lastIndexOf("/");
    const dir = slash >= 0 ? path.slice(0, slash + 1) : "";
    const name = slash >= 0 ? path.slice(slash + 1) : path;
    const dot = name.lastIndexOf(".");
    const stem = dot > 0 ? name.slice(0, dot) : name;
    const ext = dot > 0 ? name.slice(dot) : "";
    return `${dir}${stem}-restored-${randomBytes(3).toString("hex")}${ext}`;
}

/**
 * Raised when the bin cannot hold something, which is a fact about where the
 * item lives rather than about the item.
 *
 * The bin is a database row pointing at a moved file, and that row belongs to a
 * storage connection. A server or a container browsed directly is not one - it
 * has no row to point at - so trashing there would either fail deep inside
 * Prisma with a foreign-key error, or move the file somewhere nothing records,
 * which is worse: the file is gone from where it was and in nobody's bin.
 */
export class TrashUnavailableError extends Error {
    public constructor(message: string) {
        super(message);
        this.name = "TrashUnavailableError";
    }
}

/** Whether a source is one the bin can record against. */
function trackable(connectionId: string): boolean {
    return !connectionId.includes(":");
}

/**
 * Move several items into the bin over one open connection.
 *
 * The difference between this and calling `moveToTrash` in a loop is the whole
 * point of it: that loop opened and closed a session per file, so binning seven
 * thousand of them was seven thousand SMB or SSH handshakes at a NAS that had
 * done nothing to deserve them. This opens one, moves everything through it, and
 * writes the rows in a single insert.
 *
 * A refusal on one path does not stop the rest - somebody clearing out a folder
 * wants the other six thousand moved - so what comes back is which ones failed
 * and why, for the caller to record and show.
 */
export async function moveManyToTrash(
    ownerId: string,
    connectionId: string,
    paths: readonly string[]
): Promise<{ moved: string[]; failures: { path: string; reason: string }[] }> {
    if (!trackable(connectionId)) {
        throw new TrashUnavailableError(
            "This source has no trash. Use Delete permanently instead."
        );
    }

    const moved: string[] = [];
    const failures: { path: string; reason: string }[] = [];

    const driver = await getDriver(connectionId, ownerId);
    try {
        // Once, not once per file. The bin folder either exists or is made here,
        // and every move below lands in it.
        try {
            await driver.mkdir(TRASH_DIR);
        } catch {
            // Already there, or the driver makes parents implicitly.
        }

        for (const path of paths) {
            const source = normalizeRelPath(path);
            // Polaris' own hidden folder is never binned, and neither is nothing.
            if (!source || source === POLARIS_DIR || source.startsWith(`${POLARIS_DIR}/`)) continue;
            try {
                // Something that is not there any more is already in the state the
                // caller asked for - a stale listing, or two people pressing
                // Delete on the same row.
                if (!(await exists(driver, source))) {
                    moved.push(source);
                    continue;
                }
                const stat = await driver.stat(source);
                const name = baseName(source) || source;
                const trashPath = `${TRASH_DIR}/${randomBytes(6).toString("hex")}-${name}`;
                await driver.move(source, trashPath);
                await moveItemSizes(connectionId, source, trashPath).catch(() => undefined);
                // Recorded immediately, not with the others at the end.
                //
                // The row is what makes a file in the bin a thing anybody can
                // see or put back; without it the file is in a hidden folder
                // with nothing pointing at it, and this product's first rule is
                // that a terminal is not a requirement for anything. Batching
                // the writes left up to a hundred files in that state at once,
                // for as long as the batch took - and a container that goes away
                // mid-rollover is exactly when it would happen.
                //
                // What the batching was avoiding is real and is still avoided:
                // the row is written after its own move, never before, so a move
                // that fails leaves no bin entry pointing at a file that is
                // still where it was. One insert against the local database, per
                // file that has just crossed a network - it does not show.
                await prisma.trashItem.create({
                    data: {
                        ownerId,
                        connectionId,
                        name,
                        originalPath: source,
                        trashPath,
                        kind: stat.kind,
                        size: stat.size
                    }
                });
                moved.push(source);
            } catch (caught) {
                failures.push({
                    path: source,
                    reason: caught instanceof Error ? caught.message : "Could not move it"
                });
            }
        }
    } finally {
        await driver.dispose();
    }

    await invalidateFolderSizesMany(connectionId, moved);
    return { moved, failures };
}

/** Move an item into the connection's trash folder and record it. */
export async function moveToTrash(
    ownerId: string,
    connectionId: string,
    path: string
): Promise<void> {
    const source = normalizeRelPath(path);
    // Never trash Polaris's own hidden folder (the bin, quarantine, ...).
    if (!source || source === POLARIS_DIR || source.startsWith(`${POLARIS_DIR}/`)) return;
    if (!trackable(connectionId)) {
        throw new TrashUnavailableError(
            "This source has no trash. Use Delete permanently instead."
        );
    }
    const driver = await getDriver(connectionId, ownerId);
    try {
        await trashWithDriver(driver, ownerId, connectionId, source);
    } finally {
        await driver.dispose();
    }
    await invalidateFolderSizes(connectionId, source);
}

/** Whether replacing a file on this source can put the old one in the bin. */
export function hasTrash(connectionId: string): boolean {
    return trackable(connectionId);
}

/**
 * `moveToTrash` over a driver the caller already holds and has authorized - for
 * a write that retires a file as one step of its own, such as an upload that
 * replaces one. The bin row is recorded against `ownerId`, the person whose
 * action put it there, so it is in their bin to restore.
 */
export async function trashWithDriver(
    driver: Driver,
    ownerId: string,
    connectionId: string,
    path: string
): Promise<void> {
    const source = normalizeRelPath(path);
    if (!source || source === POLARIS_DIR || source.startsWith(`${POLARIS_DIR}/`)) return;
    if (!trackable(connectionId)) {
        throw new TrashUnavailableError(
            "This source has no trash. Use Delete permanently instead."
        );
    }
    // Something that is not there any more is already in the state the caller
    // asked for. Two people pressing Delete on the same row, or a stale
    // listing, should not produce an error about a file nobody has.
    if (!(await exists(driver, source))) return;
    const stat = await driver.stat(source);
    const name = baseName(source) || source;
    const trashPath = `${TRASH_DIR}/${randomBytes(6).toString("hex")}-${name}`;
    try {
        await driver.mkdir(TRASH_DIR);
    } catch {
        // Trash folder already exists (or the driver made it implicitly).
    }
    await driver.move(source, trashPath);
    await moveItemSizes(connectionId, source, trashPath).catch(() => undefined);
    await prisma.trashItem.create({
        data: {
            ownerId,
            connectionId,
            name,
            originalPath: source,
            trashPath,
            kind: stat.kind,
            size: stat.size
        }
    });
}

/** Every trashed item owned by the user, newest first, with its connection name. */
export async function listTrash(ownerId: string) {
    return prisma.trashItem.findMany({
        where: { ownerId },
        orderBy: { deletedAt: "desc" },
        include: { connection: { select: { name: true } } }
    });
}

/** What a batched bin operation did: the rows it finished, and why the rest did not. */
export interface TrashBatchOutcome {
    done: string[];
    /** `cause` is the original error, for a caller that words its own message;
     *  it is not for sending to the browser. */
    failures: { id: string; reason: string; cause?: unknown }[];
}

type TrashRow = Awaited<ReturnType<typeof prisma.trashItem.findMany>>[number];

/** Finished rows dropped from the bin per write, so a failure strands at most this many. */
const TRASH_FLUSH = 50;

/**
 * Run `step` over each of the owner's rows among `ids`, one open connection per
 * storage connection rather than one per item - selecting two hundred files in
 * the bin and pressing Restore is two hundred moves, not two hundred handshakes.
 *
 * An id that is not the owner's, or no longer in the bin, counts as done: it is
 * already in the state the caller asked for. A refusal on one item does not stop
 * the rest; it comes back with its reason.
 */
async function eachTrashRow(
    ownerId: string,
    ids: readonly string[],
    step: (driver: Driver, row: TrashRow) => Promise<void>
): Promise<{ outcome: TrashBatchOutcome; finished: TrashRow[] }> {
    const unique = [...new Set(ids)];
    const rows = await prisma.trashItem.findMany({ where: { ownerId, id: { in: unique } } });
    const found = new Set(rows.map((row: TrashRow) => row.id));
    const outcome: TrashBatchOutcome = {
        done: unique.filter((id) => !found.has(id)),
        failures: []
    };
    const finished: TrashRow[] = [];
    let pending: TrashRow[] = [];
    const flush = async () => {
        const batch = pending;
        pending = [];
        if (batch.length === 0) return;
        try {
            await prisma.trashItem.deleteMany({
                where: { ownerId, id: { in: batch.map((row) => row.id) } }
            });
            finished.push(...batch);
        } catch (caught) {
            for (const row of batch)
                outcome.failures.push({
                    id: row.id,
                    reason: "Could not update the bin",
                    cause: caught
                });
        }
    };
    const byConnection = new Map<string, TrashRow[]>();
    for (const row of rows)
        byConnection.set(row.connectionId, [...(byConnection.get(row.connectionId) ?? []), row]);

    for (const [connectionId, items] of byConnection) {
        let driver: Driver;
        try {
            driver = await getDriver(connectionId, ownerId);
        } catch (caught) {
            const reason =
                caught instanceof Error && caught.message ? caught.message : "Could not reach it";
            for (const item of items) outcome.failures.push({ id: item.id, reason, cause: caught });
            continue;
        }
        try {
            for (const item of items) {
                try {
                    await step(driver, item);
                    pending.push(item);
                } catch (caught) {
                    outcome.failures.push({
                        id: item.id,
                        reason:
                            caught instanceof Error && caught.message
                                ? caught.message
                                : "Could not do it",
                        cause: caught
                    });
                }
                if (pending.length >= TRASH_FLUSH) await flush();
            }
        } finally {
            await driver.dispose();
        }
    }
    await flush();
    outcome.done.push(...finished.map((row) => row.id));
    return { outcome, finished };
}

/** Restore trashed items to their original paths (renamed where a path is taken). */
export async function restoreTrashItems(
    ownerId: string,
    ids: readonly string[]
): Promise<TrashBatchOutcome> {
    const restored = new Map<string, string[]>();
    const { outcome } = await eachTrashRow(ownerId, ids, async (driver, row) => {
        const destination = await freeDestination(driver, row.originalPath);
        await driver.move(row.trashPath, destination);
        await moveItemSizes(row.connectionId, row.trashPath, destination).catch(() => undefined);
        restored.set(row.connectionId, [...(restored.get(row.connectionId) ?? []), destination]);
    });
    for (const [connectionId, paths] of restored)
        await invalidateFolderSizesMany(connectionId, paths);
    return outcome;
}

/** Permanently delete trashed items. A file already gone still drops its record. */
export async function deleteTrashItemsForever(
    ownerId: string,
    ids: readonly string[]
): Promise<TrashBatchOutcome> {
    const { outcome } = await eachTrashRow(ownerId, ids, async (driver, row) => {
        try {
            await driver.delete(row.trashPath, { recursive: true });
            await forgetItemSizes(row.connectionId, row.trashPath).catch(() => undefined);
        } catch {
            // Already gone; drop the record regardless.
        }
    });
    return outcome;
}

/** Restore a trashed item to its original path (renamed if that path is taken). */
export async function restoreTrash(ownerId: string, id: string): Promise<void> {
    const outcome = await restoreTrashItems(ownerId, [id]);
    const failure = outcome.failures[0];
    if (failure) throw failure.cause ?? new Error(failure.reason);
}

/** Permanently delete a single trashed item. */
export async function deleteTrashForever(ownerId: string, id: string): Promise<void> {
    const outcome = await deleteTrashItemsForever(ownerId, [id]);
    const failure = outcome.failures[0];
    if (failure) throw failure.cause ?? new Error(failure.reason);
}

/** Permanently delete every trashed item the user owns. */
export async function emptyTrash(ownerId: string): Promise<void> {
    const rows = await prisma.trashItem.findMany({ where: { ownerId } });
    const byConnection = new Map<string, typeof rows>();
    for (const row of rows) {
        const list = byConnection.get(row.connectionId) ?? [];
        list.push(row);
        byConnection.set(row.connectionId, list);
    }
    for (const [connectionId, items] of byConnection) {
        const driver = await getDriver(connectionId, ownerId);
        try {
            for (const item of items) {
                try {
                    await driver.delete(item.trashPath, { recursive: true });
                    await forgetItemSizes(connectionId, item.trashPath).catch(() => undefined);
                } catch {
                    // Best effort per item.
                }
            }
        } finally {
            await driver.dispose();
        }
    }
    await prisma.trashItem.deleteMany({ where: { ownerId } });
}

/** The most items one owner's sweep deletes in a pass; the rest go next pass. */
const SWEEP_BATCH = 500;
const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * Delete for good what has sat in each person's bin longer than they chose in
 * Drive > Settings. Somebody who never chose keeps their bin until they empty
 * it, as Drive always did.
 *
 * The choice is held in a JSON document, so the rows that name a choice at all
 * are found first and read in code; there is one per person who changed a Drive
 * setting. Never throws: one unreachable storage must not stop the sweep for
 * everybody else.
 */
export async function sweepDriveTrash(): Promise<number> {
    const rows = await prisma.drivePreference.findMany({
        where: { value: { contains: '"trashKeepDays"' } },
        select: { userId: true, value: true }
    });
    let deleted = 0;
    for (const row of rows) {
        const days = readDrivePreferences(row.value).trashKeepDays;
        if (days <= 0) continue;
        try {
            const old = await prisma.trashItem.findMany({
                where: {
                    ownerId: row.userId,
                    deletedAt: { lt: new Date(Date.now() - days * DAY_MS) }
                },
                select: { id: true },
                orderBy: { deletedAt: "asc" },
                take: SWEEP_BATCH
            });
            if (old.length === 0) continue;
            const outcome = await deleteTrashItemsForever(
                row.userId,
                old.map((item) => item.id)
            );
            deleted += old.length - outcome.failures.length;
        } catch (caught) {
            console.error("drive: trash sweep failed for one account", caught);
        }
    }
    return deleted;
}
