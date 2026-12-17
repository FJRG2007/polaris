/**
 * Which backups are really being written, and which only say so.
 *
 * A run records itself as `running` and its point as `creating` before it reads
 * a byte, so one whose process died - an update, a restart, out of memory - is
 * left saying so for ever: a row nobody can delete and a failure nobody counts.
 * A run is alive while this process holds it, or while it is too recent to rule
 * out the other web container that serves beside this one during an update.
 */

import { prisma } from "@polaris/db";

/** Why a run nobody finished reads as failed. */
export const STOPPED_EARLY = "Stopped before it finished";

const BOOTED_AT = Date.now() - process.uptime() * 1000;

/** How long after the process starts before the schedule may take a backup, and
 *  before a run from an earlier process is taken for dead. */
const BOOT_GRACE_MS = Number(process.env.POLARIS_BACKUP_BOOT_GRACE_MS ?? 10 * 60 * 1000);

/** No run another process started is believed after this long. */
const LONGEST_RUN_MS = 24 * 60 * 60 * 1000;

/** The jobs and points being worked on here. On `globalThis` because the server
 *  can hold this module once per bundle, and they have to agree. */
const holder = globalThis as typeof globalThis & { __polarisBackupWork?: Set<string> };
const held = (holder.__polarisBackupWork ??= new Set<string>());

/** Whether the process has only just started. */
export function inBootGrace(now: number = Date.now()): boolean {
    return now - BOOTED_AT < BOOT_GRACE_MS;
}

/** Mark rows as being worked on by this process; call the answer when done. */
export function holdWork(ids: readonly string[]): () => void {
    for (const id of ids) held.add(id);
    return () => {
        for (const id of ids) held.delete(id);
    };
}

/** The rows this process is working on. */
export function heldWork(): string[] {
    return [...held];
}

/** What started before this, and is not held here, has nobody writing it. */
function abandonedBefore(now: number): Date {
    const tooLong = now - LONGEST_RUN_MS;
    return new Date(inBootGrace(now) ? tooLong : Math.max(tooLong, BOOTED_AT));
}

/** Whether a point still marked `creating` has nobody writing it any more. */
export function isAbandoned(
    point: { readonly id: string; readonly status: string; readonly createdAt: Date },
    now: number = Date.now()
): boolean {
    return (
        point.status === "creating" && !held.has(point.id) && point.createdAt < abandonedBefore(now)
    );
}

/** Close what an earlier process left open, so it can be read, counted and deleted. */
export async function closeAbandonedRuns(now: number = Date.now()): Promise<void> {
    const before = { lt: abandonedBefore(now) };
    const notHeld = { notIn: heldWork() };
    await prisma.recoveryPoint.updateMany({
        where: { status: "creating", createdAt: before, id: notHeld },
        data: { status: "failed", error: STOPPED_EARLY }
    });
    await prisma.backupJob.updateMany({
        where: { type: "backup", status: "running", startedAt: before, id: notHeld },
        data: { status: "failed", finishedAt: new Date(now), error: STOPPED_EARLY }
    });
}
