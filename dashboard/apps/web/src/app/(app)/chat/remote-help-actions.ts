"use server";

/**
 * Sending a remote support code to people in Polaris, and what its card shows.
 * Only whoever made the code sends it, only to people they may message, and each
 * gets a message through the same send as a typed one. The nine digits are never
 * part of a request here: a sealed message is written by the browser, and a
 * plain one goes without them (lib/chat/remote-help-card.ts).
 */

import { z } from "zod";
import * as messages from "@/lib/chat/messages";
import { friendIds } from "@/lib/friends-service";
import * as card from "@/lib/chat/remote-help-card";
import { openDirect } from "@/lib/chat/chat-service";
import { translatorFor } from "@/lib/i18n/translate";
import { recordAudit } from "@/lib/audit-service";
import { rateLimit } from "@/lib/rate-limit-service";
import { getTranslations } from "@/lib/i18n/request";
import { getUserLocale } from "@/lib/i18n/locale-service";
import { requirePermission, requireUser } from "@/lib/session";
import { chatE2eeState, type ChatE2eeState } from "@/lib/chat/e2ee/flag";
import { conversationSealed } from "@/lib/chat/e2ee/sealed-conversation";
import { readRemoteHelp, shareableSupportCode } from "@/lib/chat/remote-help-card-service";
import { ChatAccessError, directReachable, searchForConversation } from "@/lib/chat/access";

/** People one press may send to: a code works for one of them. */
const PER_SEND = 8;

const sendSchema = z
    .object({
        sessionId: z.string().uuid(),
        recipientIds: z.array(z.string().min(1).max(64)).min(1).max(PER_SEND)
    })
    .strict();

/** The picker's search: who this person may message, friends first. */
export async function searchRemoteHelpRecipientsAction(
    query: string
): Promise<{ results: { id: string; name: string }[]; withheld: number }> {
    const user = await requirePermission("chat.use");
    const [found, friends] = await Promise.all([
        searchForConversation({ id: user.id }, String(query ?? "").slice(0, 100), 24),
        friendIds(user.id)
    ]);
    const results = [...found.people]
        .sort((a, b) => Number(friends.has(b.id)) - Number(friends.has(a.id)))
        .slice(0, 8)
        .map(({ id, name }) => ({ id, name }));
    return { results, withheld: found.withheld };
}

export type RemoteHelpSendResult =
    | { error: string }
    | {
          error?: undefined;
          /** Sent without the digits: their chat is not end-to-end encrypted. */
          sent: string[];
          /** Conversations only the sender's browser can write into. */
          sealed: { userId: string; channelId: string; handle: string; label: string }[];
          userId: string;
          e2ee: ChatE2eeState;
      };

export async function sendRemoteHelpAction(input: unknown): Promise<RemoteHelpSendResult> {
    const user = await requirePermission("chat.use");
    const t = await getTranslations("chat");
    const parsed = sendSchema.safeParse(input);
    if (!parsed.success) return { error: t("remoteHelpCard.errors.invalid") };
    const { sessionId } = parsed.data;
    const share = await shareableSupportCode(user.id, sessionId);
    if (!share) return { error: t("remoteHelpCard.errors.gone") };
    if (!(await rateLimit(`remote-help-send:${user.id}`, 20, 60_000)).ok)
        return { error: t("remoteHelpCard.errors.limited") };

    const actor = { id: user.id };
    const reachable = await directReachable(actor, [...new Set(parsed.data.recipientIds)]);
    const sent: string[] = [];
    const sealed: { userId: string; channelId: string; handle: string; label: string }[] = [];
    for (const recipientId of reachable) {
        try {
            const locale = await getUserLocale(recipientId);
            const label = translatorFor(locale, "chat")("remoteHelpCard.label");
            const channelId = await openDirect(actor, [recipientId]);
            if (await conversationSealed(channelId)) {
                sealed.push({ userId: recipientId, channelId, handle: share.handle, label });
                continue;
            }
            const body = card.remoteHelpMark(share.handle, label);
            await messages.send(actor, { channelId, body, replyToId: null }, [], null);
            sent.push(recipientId);
        } catch (error) {
            // One person who cannot be reached never costs the others theirs.
            if (!(error instanceof ChatAccessError))
                console.error("remote help: a code could not be sent", error);
        }
    }
    const recipients = [...sent, ...sealed.map((one) => one.userId)];
    if (recipients.length > 0)
        await recordAudit({
            actorId: user.id,
            action: "remote-desktops.support.sent",
            targetType: "SupportSession",
            targetId: sessionId,
            metadata: { recipients, issuer: share.issuer }
        });
    return { sent, sealed, userId: user.id, e2ee: await chatE2eeState() };
}

export async function readRemoteHelpCardAction(
    handle: unknown
): Promise<card.RemoteHelpCardView | null> {
    const parsed = card.remoteHelpHandleSchema.safeParse(handle);
    if (!parsed.success) return null;
    const user = await requireUser();
    return readRemoteHelp(user.id, parsed.data);
}
