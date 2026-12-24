"use server";

/**
 * The Mail app's administrator settings: the switch for Dymo API's spam check
 * on new senders, and asking again after it stopped.
 */

import { revalidatePath } from "next/cache";
import { requireAdmin } from "@/lib/session";
import { recordAudit } from "@/lib/audit-service";
import { getTranslations } from "@/lib/i18n/request";
import { appSettingsPath } from "@/lib/apps/app-settings";
import {
    clearDymoSpamBreaker,
    dymoSpamOverview,
    saveDymoSpamSettings,
    type DymoSpamOverview
} from "@/lib/mailbox/dymo-spam";

/** Turn the check on or off. Turning it on needs Dymo API set up with a key:
 *  without one it could never answer, so the switch is refused rather than
 *  stored as on and silently doing nothing. */
export async function setDymoSpamAction(
    input: unknown
): Promise<{ error?: string; overview?: DymoSpamOverview }> {
    const admin = await requireAdmin();
    const t = await getTranslations("admin");
    const wanted = (input as { enabled?: unknown } | null)?.enabled;
    if (wanted === true && !(await dymoSpamOverview()).configured)
        return { error: t("mailApp.dymoSpam.notSetUp") };
    let saved;
    try {
        saved = await saveDymoSpamSettings(input);
    } catch {
        return { error: t("mailApp.errors.notSaved") };
    }
    await recordAudit({
        actorId: admin.id,
        action: "mail.dymoSpam.set",
        targetType: "setting",
        targetId: "mail.dymoSpam",
        metadata: { ...saved }
    });
    revalidatePath(appSettingsPath("mail"));
    return { overview: await dymoSpamOverview() };
}

/** Let the next new message ask again after a refusal stopped the checks. */
export async function retryDymoSpamAction(): Promise<{ error?: string; overview?: DymoSpamOverview }> {
    await requireAdmin();
    try {
        await clearDymoSpamBreaker();
    } catch {
        return { error: (await getTranslations("admin"))("mailApp.errors.notSaved") };
    }
    revalidatePath(appSettingsPath("mail"));
    return { overview: await dymoSpamOverview() };
}
