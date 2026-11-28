"use server";

import { z } from "zod";
import { requireAdmin } from "@/lib/session";
import * as pilot from "@/lib/chat/e2ee/pilot";
import { recordAudit } from "@/lib/audit-service";
import { getTranslations } from "@/lib/i18n/request";

const modeSchema = z.enum(["off", "pilot"]);
const channelId = z.string().trim().uuid();

type Translate = Awaited<ReturnType<typeof getTranslations>>;

/** A refusal in the reader's words; anything else is logged and answered generically. */
function refusalText(t: Translate, caught: unknown, what: string): string {
    if (caught instanceof pilot.SealedPilotRefusal) return t(`security.chatE2ee.errors.${caught.reason}`);
    console.error(`polaris: the sealed chat pilot could not ${what}:`, caught);
    return t("security.chatE2ee.errors.failed");
}

/** Off, or test end-to-end encrypted chat in chosen chats. */
export async function setChatE2eeModeAction(input: unknown): Promise<{ state: pilot.PilotOverview["state"] } | { error: string }> {
    const user = await requireAdmin();
    const t = await getTranslations("admin");
    const parsed = modeSchema.safeParse(input);
    if (!parsed.success) return { error: t("security.chatE2ee.errors.failed") };
    try {
        const state = await pilot.setSealedPilot(parsed.data);
        await recordAudit({ actorId: user.id, action: "chat.e2ee.rollout", targetType: "setting", targetId: "chat.e2ee.rollout", metadata: { mode: parsed.data, state } });
        return { state };
    } catch (caught) {
        return { error: refusalText(t, caught, "change its mode") };
    }
}

/** Take a chat out of the test while nothing in it is sealed yet. */
export async function removePilotChatAction(input: unknown): Promise<{ ok: true } | { error: string }> {
    const user = await requireAdmin();
    const t = await getTranslations("admin");
    const parsed = channelId.safeParse(input);
    if (!parsed.success) return { error: t("security.chatE2ee.errors.notFound") };
    try {
        await pilot.removePilotChat(parsed.data);
        await recordAudit({ actorId: user.id, action: "chat.e2ee.pilot.remove", targetType: "chatChannel", targetId: parsed.data });
        return { ok: true };
    } catch (caught) {
        return { error: refusalText(t, caught, "take a chat out") };
    }
}
