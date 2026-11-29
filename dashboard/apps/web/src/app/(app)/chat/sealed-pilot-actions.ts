"use server";

import { z } from "zod";
import * as pilot from "@/lib/chat/e2ee/pilot";
import { requirePermission } from "@/lib/session";
import { recordAudit } from "@/lib/audit-service";
import { channelAccess } from "@/lib/chat/access";
import { getTranslations } from "@/lib/i18n/request";

const channelId = z.string().trim().uuid();
const chooseSchema = z.object({ channelId, chosen: z.boolean() });

/**
 * What a conversation's details show about the sealed-chat pilot: null unless
 * the reader is an instance admin (`mayRunSealedPilot`, the check the writes
 * below make too), the pilot is on, and the reader is in the conversation.
 */
export async function sealedPilotAction(input: unknown): Promise<pilot.PilotConversationView | null> {
    const user = await requirePermission("chat.use");
    const parsed = channelId.safeParse(input);
    if (!parsed.success || !pilot.mayRunSealedPilot(user)) return null;
    if (!(await channelAccess({ id: user.id }, parsed.data))) return null;
    const view = await pilot.pilotConversation(parsed.data);
    return view.state === "pilot" ? view : null;
}

/** Put this conversation under test, or take it out while nothing in it is sealed yet. */
export async function chooseSealedPilotAction(input: unknown): Promise<{ ok: true } | { error: string }> {
    const user = await requirePermission("chat.use");
    const t = await getTranslations("chat");
    const parsed = chooseSchema.safeParse(input);
    if (!parsed.success || !pilot.mayRunSealedPilot(user)) return { error: t("sealedPilot.errors.notAllowed") };
    if (!(await channelAccess({ id: user.id }, parsed.data.channelId))) return { error: t("sealedPilot.errors.notFound") };
    try {
        if (parsed.data.chosen) await pilot.addPilotChat(parsed.data.channelId);
        else await pilot.removePilotChat(parsed.data.channelId);
        await recordAudit({
            actorId: user.id,
            action: parsed.data.chosen ? "chat.e2ee.pilot.add" : "chat.e2ee.pilot.remove",
            targetType: "chatChannel",
            targetId: parsed.data.channelId
        });
        return { ok: true };
    } catch (caught) {
        if (caught instanceof pilot.SealedPilotRefusal) return { error: t(`sealedPilot.errors.${caught.reason}`) };
        console.error("polaris: a chat could not be put under the sealed chat test:", caught);
        return { error: t("sealedPilot.errors.failed") };
    }
}
