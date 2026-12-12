"use server";

/**
 * The security profile an account holds itself to, on top of the instance's.
 *
 * An account can raise what it is held to and never drop below the instance's
 * profile: choosing the instance's level, or anything under it, clears the
 * account's own choice. Lowering its own is what somebody holding a borrowed
 * session would do first, so that asks for a fresh proof; raising never does.
 *
 * "Always ask for the second step" travels with it and follows the same rule:
 * turning it off asks for the fresh proof, and while the instance has it on the
 * account's own switch is not the account's to change.
 */

import { prisma } from "@polaris/db";
import { revalidatePath } from "next/cache";
import { requireUser } from "@/lib/session";
import { localized } from "./action-messages";
import { recordAudit } from "@/lib/audit-service";
import { stepUpRefusal } from "@/lib/step-up-gate";
import { getTranslations } from "@/lib/i18n/request";
import { newDeviceRefusal } from "@/lib/device-grace";
import { securityProfileChoiceSchema, securityProfileRank } from "@polaris/core";
import {
    getInstanceAlwaysAsk,
    getInstanceSecurityProfile,
    securityProfileOf
} from "@/lib/security-profile";
import {
    readAccountAlwaysAsk,
    readAccountSecurityProfile,
    revokeTrustedDevices,
    setAccountAlwaysAsk,
    setAccountSecurityProfile,
    twoFactorEnabled
} from "@polaris/auth";

export async function setOwnSecurityProfileAction(
    input: unknown
): Promise<{ error?: string; ok?: string; stepUp?: boolean }> {
    const user = await requireUser();
    const t = await getTranslations("accountSecurity");
    const parsed = securityProfileChoiceSchema.safeParse(input);
    if (!parsed.success) return { error: t("errors.unreadable") };
    const blocked = await newDeviceRefusal(user);
    if (blocked) return localized({ error: blocked });

    const choice = parsed.data.level;
    const [instance, own, effective, instanceAlwaysAsk, ownAlwaysAsk] = await Promise.all([
        getInstanceSecurityProfile(),
        readAccountSecurityProfile(user.id),
        securityProfileOf(user.id),
        getInstanceAlwaysAsk(),
        readAccountAlwaysAsk(user.id)
    ]);
    // Left as stored when not sent, and while the instance decides it for everyone.
    const nextAlwaysAsk = instanceAlwaysAsk
        ? ownAlwaysAsk
        : (parsed.data.alwaysAsk ?? ownAlwaysAsk);
    const alwaysAskChanged = nextAlwaysAsk !== ownAlwaysAsk;
    // At or under the instance's level the account's own choice adds nothing.
    if (choice !== "off" && securityProfileRank(choice) < securityProfileRank(instance?.level)) {
        return { error: t("profile.belowInstance") };
    }
    const stored =
        choice === "off" || securityProfileRank(choice) <= securityProfileRank(instance?.level)
            ? null
            : choice;
    const profileChanged = (own?.level ?? null) !== stored;
    if (!profileChanged && !alwaysAskChanged) return { ok: t("profile.saved") };

    const next = stored ?? instance?.level ?? "off";
    if (
        securityProfileRank(next) < securityProfileRank(effective?.level) ||
        (ownAlwaysAsk && !nextAlwaysAsk)
    ) {
        const unproved = await stepUpRefusal(user, "account-profile");
        if (unproved) return unproved;
    }
    if (
        profileChanged &&
        stored !== null &&
        securityProfileRank(next) >= securityProfileRank(effective?.level)
    ) {
        // Every profile asks for a second factor, and Maximum for a key. Raising
        // without them would hold this account's own next sign-in on a step it
        // has not prepared for, so the screen sends it to set them up first.
        if (!(await twoFactorEnabled(user.id))) return { error: t("profile.needsSecondFactor") };
        if (
            stored === "maximum" &&
            (await prisma.passkey.count({ where: { userId: user.id } })) === 0
        ) {
            return { error: t("profile.needsKey") };
        }
    }

    if (profileChanged) await setAccountSecurityProfile(user.id, stored);
    if (alwaysAskChanged) await setAccountAlwaysAsk(user.id, nextAlwaysAsk);
    // Nothing is remembered from here on, so the browsers remembered before stop being listed as such.
    if (alwaysAskChanged && nextAlwaysAsk) await revokeTrustedDevices(user.id);
    await recordAudit({
        actorId: user.id,
        action: "account.security-profile.updated",
        targetType: "user",
        targetId: user.id,
        metadata: {
            from: own?.level ?? "off",
            to: stored ?? "off",
            ...(alwaysAskChanged ? { alwaysAskSecondStep: nextAlwaysAsk } : {})
        }
    });
    revalidatePath("/account/security", "layout");
    return { ok: t("profile.saved") };
}
