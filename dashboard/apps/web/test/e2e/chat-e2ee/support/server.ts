/**
 * What the scenarios read on the server's side: the MLS log in the database
 * the dashboard runs on (the same POLARIS_DATABASE_URL seed.mjs writes to), and
 * the dashboard's own log, which the workflow keeps in E2E_ARTIFACTS_DIR.
 * Read-only.
 */

import { join } from "node:path";
import { prisma } from "@polaris/db";
import { existsSync, readFileSync } from "node:fs";

/** The commits a device of `userId` made in a conversation, oldest first: who made each, and the epoch it moved from. */
export async function commitsBy(channelId: string, userId: string): Promise<{ sender: string; epoch: bigint }[]> {
    return prisma.mlsGroupEvent.findMany({
        where: { channelId, kind: "commit", sender: { startsWith: `${userId}/` } },
        orderBy: { seq: "asc" },
        select: { sender: true, epoch: true }
    });
}

/** The dashboard's log, or null where this run does not keep one (outside the workflow). */
export function serverLog(): string | null {
    const dir = process.env.E2E_ARTIFACTS_DIR;
    const file = dir ? join(dir, "server.log") : "";
    return file && existsSync(file) ? readFileSync(file, "utf8") : null;
}

export async function closeDatabase(): Promise<void> {
    await prisma.$disconnect();
}
