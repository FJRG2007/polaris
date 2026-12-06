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

/**
 * How many messages `userId` has stored in a conversation. A row on the
 * sender's screen is not yet a message sent: the send can still be waiting on
 * the group being made, and closing the page then drops it.
 */
export async function messagesBy(channelId: string, userId: string): Promise<number> {
    return prisma.chatMessage.count({ where: { channelId, authorId: userId } });
}

/** How many key packages the devices of `userId` have published: none, and no one can add the account to a group yet. */
export async function keyPackagesOf(userId: string): Promise<number> {
    return prisma.mlsKeyPackage.count({ where: { userId } });
}

/**
 * The bell alerts of `userId` that announce a device (one session's sign-in
 * alert, rewritten in place once that device joins the encrypted chats), by
 * their titles. One device is one row, however many times it asked for the key.
 */
export async function deviceAlertsOf(userId: string, titles: readonly string[]): Promise<number> {
    return prisma.notification.count({ where: { userId, title: { in: [...titles] }, conditionKey: { startsWith: "session-device:" } } });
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
