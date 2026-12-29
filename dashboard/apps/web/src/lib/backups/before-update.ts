/**
 * A copy of Polaris's own database right before it updates itself, so a release
 * that goes wrong leaves something to go back to. It is an ordinary copy: listed
 * in Backups with its reason, and restored from there.
 *
 * Never in the way of the update. A copy that fails, or that takes longer than a
 * minute, does not hold back what may be a security fix; one still being written
 * goes on while the update fetches what it needs.
 *
 * Server-only.
 */

import { runBackup } from "./service";
import { prisma } from "@polaris/db";
import { BackupRunningError } from "./runs";
import { prepareOwnCopy } from "./own-protection";

/** The longest an update waits for its copy. */
export const COPY_WAIT_MS = 60_000;
/** A copy this recent already does the job, as when an update is tried again. */
export const RECENT_COPY_MS = 15 * 60_000;

export type UpdateCopy = "copied" | "recent" | "still-running" | "failed" | "no-owner";

export async function copyBeforeUpdate(now = new Date()): Promise<UpdateCopy> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<UpdateCopy>((resolve) => {
        timer = setTimeout(() => resolve("still-running"), COPY_WAIT_MS);
    });
    try {
        return await Promise.race([copy(now), late]);
    } finally {
        clearTimeout(timer);
    }
}

async function copy(now: Date): Promise<UpdateCopy> {
    try {
        const target = await prepareOwnCopy();
        if (!target) return "no-owner";
        const recent = await prisma.recoveryPoint.findFirst({
            where: {
                resourceId: target.resourceId,
                status: "available",
                takenAt: { gt: new Date(now.getTime() - RECENT_COPY_MS) }
            },
            select: { id: true }
        });
        if (recent) return "recent";
        const outcome = await runBackup(target.resourceId, { trigger: "pre-upgrade" });
        if (outcome.status !== "failed") return "copied";
        console.error("polaris: no copy of the database was taken before the update");
        return "failed";
    } catch (error) {
        if (error instanceof BackupRunningError) return "still-running";
        console.error("polaris: no copy of the database was taken before the update:", error);
        return "failed";
    }
}
