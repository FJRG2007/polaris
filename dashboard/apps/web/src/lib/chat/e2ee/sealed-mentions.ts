/**
 * Who a sealed message names, said by the sending device beside the seal.
 *
 * A sealed message reaches the server with an empty body, and everything that
 * decides "this names me" read the body: the toast for a conversation followed
 * only for mentions skipped every sealed message, `@everyone` and `@here` told
 * nobody, and a group that keeps them to its owner could not refuse them. So
 * the device that sealed it says, right after it is stored, which accounts it
 * names and whether it names the room - ids and one word, never any text - and
 * the server takes that once, from its author, while the message is new:
 *
 * - only the author of a sealed message that is still there, within
 *   `NOTE_WINDOW_MS` of sending, and only once (a second note is answered as
 *   taken and changes nothing), so a note can never ping a room twice or long
 *   after the fact;
 * - every account named has to reach the conversation now (`channelAccess`),
 *   or it is left out: a note cannot reach outside the room;
 * - the room's own rule for `@everyone`/`@here` is asked (`refuseRoomNamed`),
 *   and a note naming the room from somebody it does not let is refused.
 *
 * What is kept is read by the toasts (`toasts.ts`), by the mark a reader's
 * list draws (`messages.ts`), and announced to the room as a plain room
 * mention is (`announceRoomNamed`), mute rules and blocks included.
 */

import { z } from "zod";
import { prisma } from "@polaris/db";
import { channelAccess, requirePostable, type ChatActor } from "@/lib/chat/access";
import { announceRoomNamed, refuseRoomNamed } from "@/lib/chat/room-mentions";
import { publishChatChange } from "@/lib/chat/live";

/** How long after sending its author may say who it names. */
export const NOTE_WINDOW_MS = 10 * 60 * 1000;
/** The most accounts one message is noted as naming. */
export const MAX_NOTED_MENTIONS = 50;

export const sealedMentionsBody = z.object({
    messageId: z.string().uuid(),
    userIds: z.array(z.string().uuid()).max(MAX_NOTED_MENTIONS).default([]),
    room: z.enum(["everyone", "here"]).nullable().default(null)
});

export type SealedMentionsInput = z.infer<typeof sealedMentionsBody>;

/** Why a note was not taken: not this account's sealed message, or too late. */
export class SealedMentionRefusal extends Error {
    constructor(readonly reason: "notYours" | "late") {
        super(`a sealed message's mentions were refused (${reason})`);
        this.name = "SealedMentionRefusal";
    }
}

/**
 * Take the author's note of who `input.messageId` names; answers what was kept
 * (`taken: false` when a note was already there). Throws `SealedMentionRefusal`,
 * or the room's own `ChatAccessError` for a room it may not name.
 */
export async function noteSealedMentions(actor: ChatActor, input: SealedMentionsInput, now = Date.now()): Promise<{ taken: boolean; userIds: string[]; room: string | null }> {
    const message = await prisma.chatMessage.findUnique({
        where: { id: input.messageId },
        select: { id: true, channelId: true, authorId: true, deletedAt: true, e2eeEpoch: true, createdAt: true, e2eeMentions: true, e2eeRoomMention: true }
    });
    if (!message || message.authorId !== actor.id || message.e2eeEpoch == null || message.deletedAt) throw new SealedMentionRefusal("notYours");
    if (now - message.createdAt.getTime() > NOTE_WINDOW_MS) throw new SealedMentionRefusal("late");
    if (message.e2eeMentions.length || message.e2eeRoomMention) return { taken: false, userIds: message.e2eeMentions, room: message.e2eeRoomMention };
    // Still somebody who may write here: a note is part of what they wrote.
    const access = await requirePostable(actor, message.channelId);
    if (input.room) await refuseRoomNamed(actor, access);
    const named = [...new Set(input.userIds)].filter((id) => id !== actor.id);
    const reach = await Promise.all(named.map((id) => channelAccess({ id }, message.channelId)));
    const userIds = named.filter((_, at) => Boolean(reach[at]));
    if (!userIds.length && !input.room) return { taken: false, userIds: [], room: null };
    // Once only, even for two notes racing: the second finds the first's and changes nothing.
    const written = await prisma.chatMessage.updateMany({
        where: { id: message.id, e2eeMentions: { isEmpty: true }, e2eeRoomMention: null },
        data: { e2eeMentions: userIds, e2eeRoomMention: input.room }
    });
    if (written.count === 0) return { taken: false, userIds: [], room: null };
    // The screens asked about this message before it was noted ask again: a toast for a conversation followed for mentions.
    publishChatChange({ channelId: message.channelId, kind: "posted", actorId: actor.id });
    // Never awaited by the note, and never allowed to fail it, as with a plain send.
    if (input.room) void announceRoomNamed(message.channelId, actor.id, new Set([input.room]), message.id, null).catch(() => undefined);
    return { taken: true, userIds, room: input.room };
}
