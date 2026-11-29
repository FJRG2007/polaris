/**
 * Whether a conversation is sealed, on its own so the plain message paths
 * (`lib/chat/messages`, `lib/chat/scheduled`) can ask it without importing the
 * sealed store, which imports them.
 *
 * A sealed conversation takes only sealed writes (docs/chat-e2ee-mls.md, "Sealed
 * only"): once its MLS group exists, a body in the clear - an older desktop or
 * extension build, the API, a message kind that has no sealed form yet - is
 * refused rather than stored beside the ciphertext for the server to read.
 */

import { prisma } from "@polaris/db";
import { chatE2eeRollout } from "./flag";
import { channelEncryptionMode, openChannelWhere } from "./encryption-policy";

/**
 * Whether a conversation is sealed: sealed chat is served, and it was chosen for
 * the pilot, or its MLS group exists
 * or the migration cut it (its history sealed, `legacy-migration.ts`) - a cut
 * conversation is sealed only before any browser has made its group - and its
 * join rule keeps it sealed: a channel made public stops sealing what is sent
 * next, while what it sealed before stays sealed (`encryption-policy.ts`).
 *
 * The one check every server-side reader asks before it reads or writes a
 * conversation in the clear (Polar, game bridges, the plain message paths).
 * In a pilot it answers true only for a chat under test, since nothing else
 * ever got a group or a cut; a chat that left the pilot after it sealed keeps
 * its answer, as one does under the kill switch, so nothing sealed is read
 * or written around.
 */
export async function conversationSealed(channelId: string): Promise<boolean> {
    const rollout = await chatE2eeRollout();
    if (rollout.state === "off") return false;
    if ((await channelEncryptionMode(channelId)) === "open") return false;
    // A chat chosen for the pilot is sealed from the moment it is chosen, before its group exists.
    if (rollout.state === "pilot" && rollout.pilot.has(channelId)) return true;
    return sealedAlready(channelId);
}

/**
 * Whether anything in a conversation is sealed yet: its MLS group exists or the
 * migration cut it. What decides whether a chat may leave the pilot: once it is,
 * its sealed messages have no plain copy to go back to.
 */
export async function sealedAlready(channelId: string): Promise<boolean> {
    const [group, cut] = await Promise.all([
        prisma.mlsGroup.count({ where: { channelId }, take: 1 }),
        prisma.chatMigration.count({ where: { channelId, state: "cut" }, take: 1 })
    ]);
    return group + cut > 0;
}

/** Which of these conversations are sealed (`conversationSealed`), in two queries for the lot. */
export async function sealedConversations(channelIds: readonly string[]): Promise<Set<string>> {
    const ids = [...new Set(channelIds)];
    if (!ids.length) return new Set();
    const rollout = await chatE2eeRollout();
    if (rollout.state === "off") return new Set();
    const [groups, cuts] = await Promise.all([
        prisma.mlsGroup.findMany({ where: { channelId: { in: ids } }, select: { channelId: true } }),
        prisma.chatMigration.findMany({ where: { channelId: { in: ids }, state: "cut" }, select: { channelId: true } })
    ]);
    const open = openChannelWhere();
    const unsealed = open
        ? new Set((await prisma.chatChannel.findMany({ where: { id: { in: ids }, ...open }, select: { id: true } })).map((row) => row.id))
        : new Set<string>();
    const chosen = rollout.state === "pilot" ? ids.filter((id) => rollout.pilot.has(id)) : [];
    return new Set([...[...groups, ...cuts].map((row) => row.channelId), ...chosen].filter((id) => !unsealed.has(id)));
}
