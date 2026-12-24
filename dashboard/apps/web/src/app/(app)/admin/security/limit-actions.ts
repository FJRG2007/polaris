"use server";

/**
 * The instance's session limits and new-device rule, as an administrator sets
 * them. Its own setting row, apart from the rest of the policy, so a save of one
 * can never reset the other. Loosening it asks for the administrator's fresh
 * proof, exactly as lowering any other protection on this screen does.
 *
 * An administrator cannot lock themselves out with it: organizations never bind
 * an administrator, a block on new devices falls back to the strongest step the
 * administrator can answer, and the caps always let the newest sign-in choose.
 */

import * as core from "@polaris/core";
import { revalidatePath } from "next/cache";
import { requireAdmin } from "@/lib/session";
import { getSetting } from "@/lib/setting-store";
import { recordAudit } from "@/lib/audit-service";
import { stepUpRefusal } from "@/lib/step-up-gate";
import { getTranslations } from "@/lib/i18n/request";
import { setInstanceSessionLimits } from "@/lib/session-limits";

export async function saveInstanceSessionLimitsAction(
    input: unknown
): Promise<{ error?: string; ok?: string; stepUp?: boolean }> {
    const admin = await requireAdmin();
    const t = await getTranslations("components");
    const parsed = core.sessionLimitLayerInputSchema.safeParse(input);
    if (!parsed.success) return { error: t("sessionLimits.errors.checkForm") };
    const next = parsed.data;
    const previous = core.parseSessionLimitLayer(await getSetting(core.SESSION_LIMITS_SETTING_KEY));
    if (JSON.stringify(previous) === JSON.stringify(next)) return { ok: t("sessionLimits.saved") };
    const lowering = core.lowersSessionLimits(previous, next);
    if (lowering) {
        const unproved = await stepUpRefusal(admin, "lower-security");
        if (unproved) return unproved;
    }
    await setInstanceSessionLimits(next);
    await recordAudit({
        actorId: admin.id,
        action: "instance.security.session-limits",
        metadata: { before: previous, after: next, ...(lowering ? { lowered: true } : {}) }
    });
    revalidatePath("/admin/security");
    return { ok: t("sessionLimits.saved") };
}
