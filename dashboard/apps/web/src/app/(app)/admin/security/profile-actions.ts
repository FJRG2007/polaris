"use server";

/**
 * The instance's security profile, as an administrator sets it.
 *
 * Its own action and its own setting row, apart from the rest of the policy, so a
 * save of either can never reset the other. Raising it needs nothing; lowering or
 * turning it off is lowering the instance's guard, so it asks for the accepted
 * risk and the administrator's own fresh proof, exactly as lowering any other
 * protection on this screen does.
 *
 * "Always ask for the second step" is saved with it: turning it on is raising
 * the guard, turning it off is lowering it, and asks for the same.
 */

import { z } from "zod";
import { prisma } from "@polaris/db";
import { revalidatePath } from "next/cache";
import { requireAdmin } from "@/lib/session";
import { stepUpRefusal } from "@/lib/step-up-gate";
import { getTranslations } from "@/lib/i18n/request";
import {
    SECURITY_PROFILE_RULES,
    securityProfileChoiceSchema
} from "@polaris/core";
import { getInstanceAlwaysAsk, getInstanceSecurityProfile } from "@/lib/security-profile";
import { applyProfile, profileLowers } from "@/lib/second-person/changes";
import { secondPerson } from "@/lib/second-person/service";

const saveSecurityProfileInput = securityProfileChoiceSchema.extend({
    acceptRisk: z.boolean().default(false)
});

export async function saveSecurityProfileAction(
    input: unknown
): Promise<{ error?: string; ok?: string; stepUp?: boolean; held?: boolean }> {
    const admin = await requireAdmin();
    const t = await getTranslations("admin");
    const parsed = saveSecurityProfileInput.safeParse(input);
    if (!parsed.success) return { error: t("security.errors.checkForm") };
    const { level: choice, acceptRisk } = parsed.data;
    const [previous, askedBefore] = await Promise.all([
        getInstanceSecurityProfile(),
        getInstanceAlwaysAsk()
    ]);
    const from = previous?.level ?? "off";
    const alwaysAsk = parsed.data.alwaysAsk ?? askedBefore;
    const profileChanged = choice !== from;
    if (!profileChanged && alwaysAsk === askedBefore) return { ok: t("security.saved") };

    const lowering = profileLowers(
        { level: from, alwaysAsk: askedBefore },
        { level: choice, alwaysAsk }
    );
    if (lowering && !acceptRisk) return { error: t("security.errors.riskNotAccepted") };
    if (lowering) {
        const unproved = await stepUpRefusal(admin, "lower-security");
        if (unproved) return unproved;
    }

    // From Maximum up every new sign-in asks for a key, the administrator's
    // included. One who holds none could not finish their own next sign-in, and
    // holding one proves keys work at this address.
    if (profileChanged && choice !== "off" && SECURITY_PROFILE_RULES[choice].phishingResistant) {
        const own = await prisma.passkey.count({ where: { userId: admin.id, disabledAt: null } });
        if (own === 0) return { error: t("security.profile.needOwnKey") };
    }

    if (lowering) {
        const held = await secondPerson(admin, "security.profile", { level: choice, alwaysAsk });
        if (held) return held;
    }
    await applyProfile(admin.id, { level: choice, alwaysAsk });
    revalidatePath("/admin/security");
    return { ok: t("security.saved") };
}
