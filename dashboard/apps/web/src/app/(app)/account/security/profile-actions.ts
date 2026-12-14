"use server";

/**
 * The security profile an account holds itself to, on top of the instance's.
 *
 * An account can raise what it is held to and never drop below the instance's
 * profile: choosing the instance's level, or anything under it, clears the
 * account's own choice. Custom sets each rule itself, and no rule may be looser
 * than the instance's. Lowering its own is what somebody holding a borrowed
 * session would do first, so that asks for a fresh proof; raising never does.
 *
 * Advanced protection is part of the profile: Lockdown turns it on, and Custom
 * carries it as the top level of "New sign-ins", the one rule merging the
 * passkey requirement and advanced protection (`newSignInLevel`). Turning it on
 * asks for the fresh proof and two passkeys, as enrolling always did; turning it
 * off - a lower level, or a lower "New sign-ins" choice - also needs this
 * session to have been opened with a passkey.
 *
 * "Always ask for the second step" has no switch on the account screen any
 * more: an account that has it on reads as Custom with remembered devices set to
 * "Never" (`accountProfileView`), and saving clears the flag while the rules
 * carry the same effect. Clearing it only counts as lowering when the rules sent
 * remember devices again. The flag is still read, so an older screen keeps
 * working, and while the instance has it on the account's own is not changed.
 */

import { prisma } from "@polaris/db";
import { revalidatePath } from "next/cache";
import { requireUser } from "@/lib/session";
import { localized } from "./action-messages";
import { recordAudit } from "@/lib/audit-service";
import { stepUpRefusal } from "@/lib/step-up-gate";
import { getTranslations } from "@/lib/i18n/request";
import { newDeviceRefusal } from "@/lib/device-grace";
import { accountSecurityFloor } from "@/lib/security-profile-floor";
import {
    accountProfileView,
    accountSecurityProfileChoiceSchema,
    looserRuleKeys,
    NO_PROFILE_RULES,
    securityProfileRank,
    securityProfileRules,
    type ActiveSecurityProfile,
    type SecurityProfileRules
} from "@polaris/core";
import {
    getInstanceAlwaysAsk,
    getInstanceSecurityProfile,
    securityProfileOf
} from "@/lib/security-profile";
import {
    ADVANCED_PROTECTION_MIN_PASSKEYS,
    readAccountAlwaysAsk,
    readAccountSecurityProfile,
    sessionOpenedWithPasskey,
    setAccountAlwaysAsk,
    setAccountSecurityProfile,
    setAdvancedProtection,
    twoFactorEnabled
} from "@polaris/auth";

const rulesOf = (profile: ActiveSecurityProfile | null): SecurityProfileRules =>
    profile ? securityProfileRules(profile) : NO_PROFILE_RULES;

export async function setOwnSecurityProfileAction(
    input: unknown
): Promise<{ error?: string; ok?: string; stepUp?: boolean }> {
    const user = await requireUser();
    const t = await getTranslations("accountSecurity");
    const parsed = accountSecurityProfileChoiceSchema.safeParse(input);
    if (!parsed.success) return { error: t("errors.unreadable") };
    const blocked = await newDeviceRefusal(user);
    if (blocked) return localized({ error: blocked });

    const { level: choice, rules: custom } = parsed.data;
    const [instance, own, effective, instanceAlwaysAsk, ownAlwaysAsk, optIn, floor] =
        await Promise.all([
            getInstanceSecurityProfile(),
            readAccountSecurityProfile(user.id),
            securityProfileOf(user.id),
            getInstanceAlwaysAsk(),
            readAccountAlwaysAsk(user.id),
            prisma.userSecurity.findUnique({
                where: { userId: user.id },
                select: { advancedProtectionAt: true }
            }),
            accountSecurityFloor(user.isAdmin)
        ]);
    // Left as stored when not sent, and while the instance decides it for everyone.
    const nextAlwaysAsk = instanceAlwaysAsk
        ? ownAlwaysAsk
        : (parsed.data.alwaysAsk ?? ownAlwaysAsk);
    const alwaysAskChanged = nextAlwaysAsk !== ownAlwaysAsk;

    const enrolled = Boolean(optIn?.advancedProtectionAt);
    // What the account is held to now, as its screen shows it: advanced protection
    // and its own "always ask" folded into the rules.
    const current = accountProfileView({ profile: effective, floor, enrolled, ownAlwaysAsk }).rules;
    // Saving exactly what an enrollment-only account shows keeps it as it is,
    // unless that also clears an "always ask" the rules would then stop carrying.
    const keepsLegacy =
        choice === "custom" &&
        enrolled &&
        !rulesOf(effective).advancedProtection &&
        !(ownAlwaysAsk && !nextAlwaysAsk) &&
        looserRuleKeys(custom!, current).length === 0 &&
        looserRuleKeys(current, custom!).length === 0;

    let stored: ActiveSecurityProfile | null;
    if (keepsLegacy) {
        stored = own;
    } else if (choice === "custom") {
        // Custom never goes under the instance: no rule looser than its profile's.
        if (looserRuleKeys(custom!, floor).length > 0) {
            return { error: t("profile.customBelowInstance") };
        }
        stored = { level: "custom", since: new Date(), rules: custom! };
    } else {
        // At or under the instance's level the account's own choice adds nothing.
        if (
            choice !== "off" &&
            securityProfileRank(choice) < securityProfileRank(instance?.level)
        ) {
            return { error: t("profile.belowInstance") };
        }
        stored =
            choice === "off" || securityProfileRank(choice) <= securityProfileRank(instance?.level)
                ? null
                : { level: choice, since: new Date() };
    }
    const profileChanged =
        (own?.level ?? null) !== (stored?.level ?? null) ||
        (stored?.level === "custom" &&
            (looserRuleKeys(rulesOf(own), stored.rules).length > 0 ||
                looserRuleKeys(stored.rules, rulesOf(own)).length > 0));

    // Advanced protection before and after: the account's own enrollment, or the
    // profile it is held to. Only the account's own choice writes the enrollment.
    const held = keepsLegacy ? current : rulesOf(stored ?? instance);
    // What the account would be held to, its own "always ask" included.
    const next = nextAlwaysAsk ? { ...held, trustedDeviceMs: 0 } : held;
    const advancedBefore = enrolled || current.advancedProtection;
    const advancedAfter = keepsLegacy || next.advancedProtection;
    const ownAdvanced =
        keepsLegacy || (stored !== null && securityProfileRules(stored).advancedProtection);
    const enrollmentChanged = ownAdvanced !== enrolled;
    if (!profileChanged && !alwaysAskChanged && !enrollmentChanged)
        return { ok: t("profile.saved") };

    // Leaving advanced protection needs a session opened with a passkey, which a
    // session taken before enrolling does not have.
    if (advancedBefore && !advancedAfter && !(await sessionOpenedWithPasskey(user.sessionId))) {
        return { error: t("profile.leaveAdvancedNeedsPasskey") };
    }
    const lowering = looserRuleKeys(next, current).length > 0 || (advancedBefore && !advancedAfter);
    if (lowering || (ownAdvanced && !enrolled)) {
        const unproved = await stepUpRefusal(user, "account-profile");
        if (unproved) return unproved;
    }
    if (alwaysAskChanged && nextAlwaysAsk && !(await twoFactorEnabled(user.id))) {
        return { error: t("profile.needsSecondFactor") };
    }
    const raising = looserRuleKeys(current, next).length > 0;
    if (profileChanged && stored !== null && raising) {
        // A requirement the account cannot meet would hold its own next sign-in
        // on a step it has not prepared for, so the screen sends it to set it up.
        const wanted = securityProfileRules(stored);
        if (wanted.secondFactor && !(await twoFactorEnabled(user.id))) {
            return { error: t("profile.needsSecondFactor") };
        }
        if (wanted.phishingResistant || wanted.advancedProtection) {
            const keys = await prisma.passkey.count({
                where: { userId: user.id, disabledAt: null }
            });
            if (keys === 0) return { error: t("profile.needsKey") };
            if (wanted.advancedProtection && !enrolled && keys < ADVANCED_PROTECTION_MIN_PASSKEYS) {
                return {
                    error: t("profile.needsKeys", { count: ADVANCED_PROTECTION_MIN_PASSKEYS })
                };
            }
        }
    }

    if (profileChanged) {
        if (stored?.level === "custom")
            await setAccountSecurityProfile(user.id, null, stored.rules);
        else await setAccountSecurityProfile(user.id, stored?.level ?? null);
    }
    if (enrollmentChanged) await setAdvancedProtection(user.id, ownAdvanced);
    if (alwaysAskChanged) await setAccountAlwaysAsk(user.id, nextAlwaysAsk);
    await recordAudit({
        actorId: user.id,
        action: "account.security-profile.updated",
        targetType: "user",
        targetId: user.id,
        metadata: {
            from: own?.level ?? "off",
            to: stored?.level ?? "off",
            ...(stored?.level === "custom" ? { rules: stored.rules } : {}),
            ...(enrollmentChanged ? { advancedProtection: ownAdvanced } : {}),
            ...(alwaysAskChanged ? { alwaysAskSecondStep: nextAlwaysAsk } : {})
        }
    });
    revalidatePath("/account/security", "layout");
    return { ok: t("profile.saved") };
}
