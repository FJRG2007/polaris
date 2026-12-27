"use server";

/**
 * Inviting people in Polaris to a party game from its waiting screen, and what
 * the invite card shows. Only the host of the match invites, only people they
 * may message, and each gets a message through the same send as a typed one.
 */

import { z } from "zod";
import { can } from "@polaris/auth";
import { prisma } from "@polaris/db";
import * as messages from "@/lib/chat/messages";
import { friendIds } from "@/lib/friends-service";
import * as card from "@/lib/chat/party-invite-card";
import { openDirect } from "@/lib/chat/chat-service";
import { translatorFor } from "@/lib/i18n/translate";
import { rateLimit } from "@/lib/rate-limit-service";
import { getTranslations } from "@/lib/i18n/request";
import { getUserLocale } from "@/lib/i18n/locale-service";
import { requirePermission, requireUser } from "@/lib/session";
import type { PartyMatchFacts } from "@/lib/app-extensions/types";
import { partyMatchFacts } from "@/lib/app-extensions/registry";
import { chatE2eeState, type ChatE2eeState } from "@/lib/chat/e2ee/flag";
import { conversationSealed } from "@/lib/chat/e2ee/sealed-conversation";
import { ChatAccessError, directReachable, searchForConversation } from "@/lib/chat/access";

/** People one press may invite. */
const PER_SEND = 50;

const sendSchema = z
    .object({
        code: card.partyCodeSchema,
        recipientIds: z.array(z.string().min(1).max(64)).min(1).max(PER_SEND)
    })
    .strict();

/** The caller's match for this code, or null. */
async function ownMatch(userId: string, code: string) {
    const match = await partyMatchFacts(code, await getUserLocale(userId));
    return match?.ownerId === userId ? match : null;
}

async function maySit(userId: string, match: PartyMatchFacts): Promise<boolean> {
    for (const permission of match.permissions)
        if (!(await can(userId, permission))) return false;
    return true;
}

/** The picker's search: who the host may message, friends first. */
export async function searchPartyInviteesAction(
    code: string,
    query: string
): Promise<{
    results: { id: string; name: string; unavailable?: string }[];
    withheld: number;
}> {
    const user = await requirePermission("chat.use");
    const parsed = card.partyCodeSchema.safeParse(code);
    const match = parsed.success ? await ownMatch(user.id, parsed.data) : null;
    if (!match) return { results: [], withheld: 0 };
    const [found, friends] = await Promise.all([
        searchForConversation({ id: user.id }, String(query ?? ""), 24),
        friendIds(user.id)
    ]);
    const first = [...found.people]
        .sort((a, b) => Number(friends.has(b.id)) - Number(friends.has(a.id)))
        .slice(0, 8);
    const t = await getTranslations("chat");
    const results = await Promise.all(
        first.map(async ({ id, name }) =>
            match.guests || (await maySit(id, match))
                ? { id, name }
                : { id, name, unavailable: t("partyCard.cannotPlay") }
        )
    );
    return { results, withheld: found.withheld };
}

export type PartyInviteResult =
    | { error: string }
    | {
          error?: undefined;
          sent: string[];
          /** Conversations only the host's browser can write into. */
          sealed: { userId: string; channelId: string; body: string }[];
          userId: string;
          e2ee: ChatE2eeState;
      };

export async function sendPartyInvitesAction(input: unknown): Promise<PartyInviteResult> {
    const user = await requirePermission("chat.use");
    const t = await getTranslations("chat");
    const parsed = sendSchema.safeParse(input);
    if (!parsed.success) return { error: t("partyCard.errors.invalid") };
    const { code } = parsed.data;
    const match = await ownMatch(user.id, code);
    if (!match) return { error: t("partyCard.errors.ended") };
    if (!(await rateLimit(`party-invite:${user.id}`, 20, 60_000)).ok)
        return { error: t("partyCard.errors.limited") };

    const actor = { id: user.id };
    const reachable = await directReachable(actor, [...new Set(parsed.data.recipientIds)]);
    const sent: string[] = [];
    const sealed: { userId: string; channelId: string; body: string }[] = [];
    for (const recipientId of reachable) {
        try {
            if (!match.guests && !(await maySit(recipientId, match))) continue;
            // In the reader's language, game name included
            const locale = await getUserLocale(recipientId);
            const facts = await partyMatchFacts(code, locale);
            if (!facts) break;
            const label = translatorFor(locale, "chat")("partyCard.label", {
                game: facts.game,
                code
            });
            const body = card.partyInviteMark(code, label);
            const channelId = await openDirect(actor, [recipientId]);
            if (await conversationSealed(channelId)) {
                sealed.push({ userId: recipientId, channelId, body });
                continue;
            }
            await messages.send(actor, { channelId, body, replyToId: null }, [], null);
            sent.push(recipientId);
        } catch (error) {
            // One person who cannot be reached never costs the others theirs.
            if (!(error instanceof ChatAccessError))
                console.error("games: a party invite could not be sent", error);
        }
    }
    return { sent, sealed, userId: user.id, e2ee: await chatE2eeState() };
}

export async function readPartyInviteCardAction(
    code: unknown
): Promise<card.PartyInviteCardView | null> {
    const parsed = card.partyCodeSchema.safeParse(code);
    if (!parsed.success) return null;
    const user = await requireUser();
    const match = await partyMatchFacts(parsed.data, await getUserLocale(user.id));
    if (!match) return { state: "ended" };
    const host = await prisma.user.findUnique({
        where: { id: match.ownerId },
        select: { name: true }
    });
    return {
        state: "open",
        code: parsed.data,
        path: match.path,
        game: match.game,
        host: host?.name ?? ""
    };
}
