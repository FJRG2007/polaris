"use server";

/**
 * The year in review's reads and its few writes. Always the signed-in account's
 * own, and never for an administrator viewing Polaris as somebody else.
 */

import { z } from "zod";
import * as core from "@polaris/core";
import { requireUser } from "@/lib/session";
import { revalidatePath } from "next/cache";
import { getUserLocale } from "@/lib/i18n/locale-service";
import { canSendRecap } from "@/lib/recap/sending";
import { openDirect } from "@/lib/chat/chat-service";
import { ChatAccessError } from "@/lib/chat/access";
import { translatorFor } from "@/lib/i18n/translate";
import { yearRecapMark } from "@/lib/chat/year-recap-card";
import * as service from "@/lib/recap/service";
import { chatE2eeState, type ChatE2eeState } from "@/lib/chat/e2ee/flag";
import { getProfileStyle, setProfileStyle } from "@/lib/profile-style-service";

const yearSchema = z.number().int().min(core.FIRST_RECAP_YEAR).max(9999);
const loadSchema = z.object({
    year: yearSchema.optional(),
    timeZone: z.string().max(64).optional()
});

export async function loadRecapAction(input: unknown): Promise<service.RecapAnswer> {
    const user = await requireUser();
    const parsed = loadSchema.safeParse(input);
    if (!parsed.success || user.viewingAs) return { state: "none" };
    return service.recapFor(user.id, parsed.data);
}

export async function loadInstanceRecapAction(
    input: unknown
): Promise<core.RecapInstanceStats | null> {
    await requireUser();
    const year = yearSchema.safeParse(input);
    const latest = core.latestRecapYear(new Date());
    if (!year.success || latest === null || year.data > latest) return null;
    return service.instanceRecap(year.data);
}

export async function setRecapEnabledAction(input: unknown): Promise<boolean> {
    const user = await requireUser();
    const enabled = z.boolean().safeParse(input);
    if (!enabled.success || user.viewingAs) return false;
    await service.setRecapEnabled(user.id, enabled.data);
    revalidatePath("/account");
    return true;
}

/** Take the type's decoration and put it on, keeping the rest of the look. */
export async function wearRecapDecorationAction(input: unknown): Promise<boolean> {
    const user = await requireUser();
    const year = yearSchema.safeParse(input);
    if (!year.success || user.viewingAs) return false;
    const decoration = await service.claimRecapDecoration(user.id, year.data);
    if (!decoration) return false;
    const style = await getProfileStyle(user.id);
    await setProfileStyle(user.id, { ...style, decoration });
    revalidatePath("/account");
    return true;
}

/** Whether a shared recap's button leads this reader to a year of their own. */
export async function recapOpenableAction(input: unknown): Promise<boolean> {
    const user = await requireUser();
    const year = yearSchema.safeParse(input);
    if (!year.success || user.viewingAs) return false;
    return service.recapOpenable(user.id, year.data);
}

export type RecapSendAnswer =
    | {
          readonly channelId: string;
          readonly userId: string;
          readonly e2ee: ChatE2eeState;
          /** The message's body, which draws the recap card (`year-recap-card.ts`). */
          readonly body: string;
      }
    | { readonly error: string | null };

/** The conversation a recap card goes to; the card itself is sent by the page, as any file is. */
export async function prepareRecapSendAction(
    input: unknown,
    year: unknown
): Promise<RecapSendAnswer> {
    const user = await requireUser();
    const recipient = z.string().uuid().safeParse(input);
    const shared = yearSchema.safeParse(year);
    if (!recipient.success || !shared.success || !(await canSendRecap(user))) return { error: null };
    try {
        const channelId = await openDirect({ id: user.id }, [recipient.data]);
        const t = translatorFor(await getUserLocale(recipient.data), "chat");
        const body = yearRecapMark(shared.data, t("yearRecapCard.label", { year: shared.data }));
        return { channelId, userId: user.id, e2ee: await chatE2eeState(), body };
    } catch (error) {
        if (!(error instanceof ChatAccessError)) throw error;
        return { error: error.textIn(await getUserLocale(user.id)) };
    }
}
