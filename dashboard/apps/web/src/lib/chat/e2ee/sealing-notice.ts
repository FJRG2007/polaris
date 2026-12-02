/**
 * The line a conversation shows when end-to-end encryption starts or stops in
 * it - WhatsApp's "Messages and calls are end-to-end encrypted" placed where it
 * happened, the way a call that ended is a line in the timeline (`notices.ts`).
 *
 * Driven by the event itself, not by the screen that caused it: the group being
 * created, the migration's cut, a rollback that leaves nothing sealed. Whatever
 * makes a conversation sealed later (DMs sealed by default) calls the same
 * `announceSealing`, so there is one line per switch whoever flipped it.
 *
 * The line is a plain system row (`kind: "system"`, no author, no seal): every
 * member reads it on every device, including one that joined after the switch
 * and holds no key for anything before it.
 *
 * Idempotent: a line is written only when it says something different from the
 * last such line in the conversation, so the same switch reported twice (two
 * devices racing, a retry, a migrated conversation that later gets its group)
 * leaves one line.
 */

import { prisma } from "@polaris/db";
import { postNoticeBody } from "@/lib/chat/notices";
import { SEALING_NOTICE_BODIES, type SealingNotice } from "@/lib/chat/notice-text";

/** The state the conversation's last encryption line announced, or null before any. */
export async function lastSealingNotice(channelId: string): Promise<SealingNotice | null> {
    const row = await prisma.chatMessage.findFirst({
        where: { channelId, kind: "system", authorId: null, body: { in: [SEALING_NOTICE_BODIES.on, SEALING_NOTICE_BODIES.off] } },
        orderBy: { createdAt: "desc" },
        select: { body: true }
    });
    if (!row) return null;
    return row.body === SEALING_NOTICE_BODIES.on ? "on" : "off";
}

/**
 * Say in the conversation that encryption is now `state`. Never throws: the
 * switch it describes has happened either way. "off" is only written after an
 * "on" - a conversation that was never sealed has nothing to stop.
 */
export async function announceSealing(channelId: string, state: SealingNotice, actorId: string | null = null): Promise<boolean> {
    try {
        const last = await lastSealingNotice(channelId);
        if (last === state || (state === "off" && last === null)) return false;
        await postNoticeBody(channelId, SEALING_NOTICE_BODIES[state], actorId ?? "");
        return true;
    } catch (caught) {
        console.warn("polaris: the encryption line could not be written:", caught);
        return false;
    }
}
