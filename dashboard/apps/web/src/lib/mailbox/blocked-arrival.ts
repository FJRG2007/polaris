/**
 * Whether a message that just arrived is from somebody this mailbox blocks.
 *
 * On the path of every message that reaches an inbox, so it is two small
 * reads: the sender off the stored row, and one lookup of their address and
 * each domain above it on the block table's unique index - however many
 * senders are blocked. A lookup that fails is logged and treated as "not
 * blocked": a broken block list must never stop mail arriving.
 */

import { prisma } from "@polaris/db";
import { addressesFrom } from "./json";
import { blockCandidates, type BlockAction } from "./block-value";

export interface ArrivalBlock {
    readonly id: string;
    readonly action: BlockAction;
}

export async function blockedArrival(
    accountId: string,
    messageId: string
): Promise<ArrivalBlock | null> {
    try {
        const message = await prisma.mailMessage.findUnique({
            where: { id: messageId },
            select: { fromJson: true }
        });
        if (!message) return null;
        const candidates = addressesFrom(message.fromJson).flatMap((one) =>
            blockCandidates(one.address)
        );
        if (candidates.length === 0) return null;
        const row = await prisma.mailBlockedSender.findFirst({
            where: { accountId, value: { in: [...new Set(candidates)] } },
            select: { id: true, action: true }
        });
        if (!row) return null;
        return { id: row.id, action: row.action === "junk" ? "junk" : "trash" };
    } catch (caught) {
        console.error(
            `polaris: the block list of mailbox ${accountId} could not be read:`,
            caught instanceof Error ? caught.message : caught
        );
        return null;
    }
}

/** One more message caught by a block, so its row says it is working. */
export async function countBlockCaught(id: string, count = 1): Promise<void> {
    await prisma.mailBlockedSender
        .update({
            where: { id },
            data: { caught: { increment: count }, lastCaughtAt: new Date() }
        })
        .catch(() => undefined);
}
