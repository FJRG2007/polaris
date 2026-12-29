/**
 * What Chat's own moderation has in force against an account: timeouts and bans
 * in its spaces and conversations, and the automatic restriction on reaching new
 * people.
 *
 * Server-only.
 */

import { prisma } from "@polaris/db";
import { spamRestrictionFor } from "@/lib/chat/spam-restriction";
import type { AccountRestriction } from "@/lib/account-standing-service";

export async function chatRestrictions(userId: string, now: Date): Promise<AccountRestriction[]> {
    const [spaceTimeouts, channelTimeouts, bans, spam] = await Promise.all([
        prisma.chatSpaceMember.findMany({
            where: { userId, timeoutUntil: { gt: now } },
            select: { timeoutUntil: true, space: { select: { name: true } } }
        }),
        prisma.chatChannelMember.findMany({
            where: { userId, timeoutUntil: { gt: now } },
            select: { timeoutUntil: true, channel: { select: { name: true } } }
        }),
        prisma.chatSpaceBan.findMany({
            where: { userId },
            select: { space: { select: { name: true } } }
        }),
        // Never fails the page: the standing stands without it.
        spamRestrictionFor(userId, now).catch(() => null)
    ]);
    return [
        ...spaceTimeouts.map((row) => ({
            kind: "timeout" as const,
            where: row.space.name,
            until: row.timeoutUntil
        })),
        ...channelTimeouts.map((row) => ({
            kind: "timeout" as const,
            // A group has a name; the odd unnamed one is still a place.
            where: row.channel.name || "a conversation",
            until: row.timeoutUntil
        })),
        ...bans.map((row) => ({ kind: "ban" as const, where: row.space.name, until: null })),
        ...(spam ? [{ kind: "spam" as const, where: String(spam.people), until: spam.until }] : [])
    ];
}
