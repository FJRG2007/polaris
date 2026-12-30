"use server";

/**
 * The season's sound pack, turned off or back on for this account. Saved on the
 * account, so it holds on every device it signs in on.
 */

import { z } from "zod";
import * as core from "@polaris/core";
import { revalidatePath } from "next/cache";
import { requireUser } from "@/lib/session";
import { getTranslations } from "@/lib/i18n/request";
import { setSeasonPreview } from "@/lib/seasonal-preview";
import {
    saveCountdownHidden,
    saveNewYearSeen,
    saveSeasonalChoice
} from "@/lib/seasonal-service";

export async function saveSeasonalAction(
    input: unknown
): Promise<{ choice?: core.SeasonalChoice; error?: string }> {
    const user = await requireUser();
    const t = await getTranslations("account");
    const parsed = core.seasonalPrefsSchema.safeParse(input);
    if (!parsed.success) return { error: t("seasonal.notSaved") };
    try {
        const choice = await saveSeasonalChoice(user.id, parsed.data);
        // The sounds are set by the frame, which the layout renders.
        revalidatePath("/", "layout");
        return { choice };
    } catch (caught) {
        console.error("[seasonal] save failed", caught);
        return { error: t("seasonal.notSaved") };
    }
}

/** Remember that this account has been greeted for a year, on every device. */
export async function seenNewYearAction(year: unknown): Promise<{ error?: string }> {
    const user = await requireUser();
    // A reader's clock can be a day either side of the server's.
    const now = new Date().getUTCFullYear();
    const parsed = z
        .number()
        .int()
        .min(now - 1)
        .max(now + 1)
        .safeParse(year);
    const t = await getTranslations("account");
    if (!parsed.success) return { error: t("seasonal.notSaved") };
    // Somebody looking through another account is not that account being greeted.
    if (!user.viewingAs) await saveNewYearSeen(user.id, parsed.data);
    return {};
}

/** Put the New Year countdown chip away for a year, or bring it back (0). */
export async function hideCountdownAction(year: unknown): Promise<{ error?: string }> {
    const user = await requireUser();
    const t = await getTranslations("account");
    const now = new Date().getUTCFullYear();
    const parsed = z
        .union([
            z.literal(0),
            z
                .number()
                .int()
                .min(now - 1)
                .max(now + 1)
        ])
        .safeParse(year);
    if (!parsed.success) return { error: t("seasonal.notSaved") };
    // Somebody looking through another account changes nothing of its own.
    if (user.viewingAs) return {};
    try {
        await saveCountdownHidden(user.id, parsed.data);
    } catch (caught) {
        console.error("[seasonal] countdown choice not saved", caught);
        return { error: t("seasonal.notSaved") };
    }
    revalidatePath("/", "layout");
    return {};
}

/** Stop previewing a season (see `lib/seasonal-preview`). Only an admin can
 *  start one, but any signed-in account may end its own: one that lost admin
 *  since still gets out of it. */
export async function stopSeasonPreviewAction(): Promise<{ error?: string }> {
    const user = await requireUser();
    await setSeasonPreview(user.sessionId, null);
    revalidatePath("/", "layout");
    return {};
}
