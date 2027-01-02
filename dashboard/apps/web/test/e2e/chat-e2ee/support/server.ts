/**
 * What the scenarios read on the server's side: the MLS log and the notices
 * in the database the dashboard runs on (the same POLARIS_DATABASE_URL seed.mjs
 * writes to), and the dashboard's own log, which the workflow keeps in
 * E2E_ARTIFACTS_DIR.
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

/** What the server holds of one stored message: whether its words are only ciphertext, and when it disappears. */
export interface StoredMessage {
    readonly sealed: boolean;
    readonly plainBody: string;
    readonly expiresAt: Date | null;
}

/**
 * The messages `userId` stored in a conversation since `since`, oldest first,
 * as the server keeps them: a sealed one has ciphertext and an empty body, so
 * the server never held the words.
 */
export async function storedBy(channelId: string, userId: string, since: Date): Promise<StoredMessage[]> {
    const rows = await prisma.chatMessage.findMany({
        where: { channelId, authorId: userId, createdAt: { gte: since } },
        orderBy: { createdAt: "asc" },
        select: { body: true, e2eeCiphertext: true, expiresAt: true },
        take: 200
    });
    return rows.map((row) => ({ sealed: row.e2eeCiphertext !== null && row.e2eeCiphertext.length > 0, plainBody: row.body, expiresAt: row.expiresAt }));
}

/** How many key packages the devices of `userId` have published: none, and no one can add the account to a group yet. */
export async function keyPackagesOf(userId: string): Promise<number> {
    return prisma.mlsKeyPackage.count({ where: { userId } });
}

/** The ids of this account's devices that have a key package published. */
export async function keyPackageDevicesOf(userId: string): Promise<string[]> {
    const rows = await prisma.mlsKeyPackage.findMany({ where: { userId }, select: { device: true }, distinct: ["device"] });
    return rows.map((row) => row.device);
}

/** What the server holds of one device in one conversation, so a failure says which step broke: counts and ids, never keys. */
export async function deviceInGroup(channelId: string, userId: string, device: string): Promise<string> {
    const address = `${userId}/${device}`;
    const [group, welcomes, commits, packages] = await Promise.all([
        prisma.mlsGroup.findUnique({ where: { channelId }, select: { epoch: true } }),
        prisma.mlsGroupEvent.findMany({ where: { channelId, recipient: address, kind: "welcome" }, select: { epoch: true, sender: true } }),
        prisma.mlsGroupEvent.count({ where: { channelId, sender: address, kind: "commit" } }),
        prisma.mlsKeyPackage.count({ where: { userId, device } })
    ]);
    const joins = welcomes.map((welcome) => `epoch ${welcome.epoch} from ${welcome.sender}`).join("; ") || "none";
    return `device ${address}: group epoch ${group?.epoch ?? "no group"}, welcomes ${joins}, own commits ${commits}, key packages left ${packages}`;
}

/**
 * The titles of the notices `userId` holds whose message names `words` - a
 * device's system, say. One device is one notice: its sign-in alert, rewritten
 * by what the device did next, never a second alert beside it (BUG-0313).
 */
export async function noticesNaming(userId: string, words: string): Promise<string[]> {
    const rows = await prisma.notification.findMany({ where: { userId, body: { contains: words } }, orderBy: { createdAt: "asc" }, select: { title: true } });
    return rows.map((row) => row.title);
}

/** The same notices as `noticesNaming`, with the id the bell marks each row with. */
export async function noticeIdsNaming(userId: string, words: string): Promise<{ id: string; title: string }[]> {
    return prisma.notification.findMany({ where: { userId, body: { contains: words } }, orderBy: { createdAt: "asc" }, select: { id: true, title: true } });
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
