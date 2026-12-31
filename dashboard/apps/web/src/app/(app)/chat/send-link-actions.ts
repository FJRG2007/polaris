"use server";

/**
 * Sending a link made on some screen to people in Polaris: each gets a message in
 * their direct chat, through the same send as a typed one. What it says is written by
 * whoever sends it, as any message is. A conversation that is end-to-end encrypted is
 * answered for the browser to write into instead.
 */

import { z } from "zod";
import * as messages from "@/lib/chat/messages";
import { requirePermission } from "@/lib/session";
import { openDirect } from "@/lib/chat/chat-service";
import { rateLimit } from "@/lib/rate-limit-service";
import { getTranslations } from "@/lib/i18n/request";
import { ChatAccessError, directReachable } from "@/lib/chat/access";
import { chatE2eeState, type ChatE2eeState } from "@/lib/chat/e2ee/flag";
import { conversationSealed } from "@/lib/chat/e2ee/sealed-conversation";

/** People one press may send to. */
const PER_SEND = 20;

const sendSchema = z
    .object({
        text: z.string().trim().min(1).max(4000),
        recipientIds: z.array(z.string().min(1).max(64)).min(1).max(PER_SEND)
    })
    .strict();

export type LinkSendResult =
    | { error: string }
    | {
          error?: undefined;
          sent: string[];
          /** Conversations only the sender's browser can write into. */
          sealed: { userId: string; channelId: string }[];
          userId: string;
          e2ee: ChatE2eeState;
      };

export async function sendLinkAction(input: unknown): Promise<LinkSendResult> {
    const user = await requirePermission("chat.use");
    const t = await getTranslations("components");
    const parsed = sendSchema.safeParse(input);
    if (!parsed.success) return { error: t("sendLink.failed") };
    if (!(await rateLimit(`send-link:${user.id}`, 20, 60_000)).ok)
        return { error: t("sendLink.limited") };
    const actor = { id: user.id };
    const reachable = await directReachable(actor, [...new Set(parsed.data.recipientIds)]);
    const sent: string[] = [];
    const sealed: { userId: string; channelId: string }[] = [];
    for (const userId of reachable) {
        try {
            const channelId = await openDirect(actor, [userId]);
            if (await conversationSealed(channelId)) {
                sealed.push({ userId, channelId });
                continue;
            }
            const body = parsed.data.text;
            await messages.send(actor, { channelId, body, replyToId: null }, [], null);
            sent.push(userId);
        } catch (error) {
            // One person who cannot be reached never costs the others theirs.
            if (!(error instanceof ChatAccessError))
                console.error("polaris: a link could not be sent:", error);
        }
    }
    return { sent, sealed, userId: user.id, e2ee: await chatE2eeState() };
}
