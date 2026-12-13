"use server";

/**
 * Advanced protection and Polar's lockdown mode: the two switches an owner
 * turns on when they want the account harder to take, or harder to trick.
 *
 * Both cost the account's strongest proof in each direction. Turning either off
 * is what an attacker holding a session would do first, so "off" is proved the
 * same way as "on" - and leaving advanced protection also needs a session
 * opened with a passkey, which a session taken before enrolling does not have.
 */

import { z } from "zod";
import { prisma } from "@polaris/db";
import { revalidatePath } from "next/cache";
import { requireUser } from "@/lib/session";
import { localized } from "./action-messages";
import { ADVANCED_PURPOSE } from "./advanced-purpose";
import { recordAudit } from "@/lib/audit-service";
import { getTranslations } from "@/lib/i18n/request";
import { newDeviceRefusal } from "@/lib/device-grace";
import { anyStepUpProofSchema, proveStepUp } from "@/lib/step-up";
import {
    ADVANCED_PROTECTION_MIN_PASSKEYS,
    sessionOpenedWithPasskey,
    setAdvancedProtection,
    setPolarLockdown
} from "@polaris/auth";

type ActionResult = { error?: string };

const switchInput = z.object({ on: z.boolean(), proof: anyStepUpProofSchema });

/**
 * Enroll in advanced protection, or leave it.
 *
 * Enrolling needs two passkeys already registered: from then on only a passkey
 * opens a new session, and an account with one has nothing left the day that
 * one is lost. Sessions already open keep working (see
 * `advancedProtectionOwesKey`), so enrolling never signs the owner out.
 */
export async function setAdvancedProtectionAction(input: unknown): Promise<ActionResult> {
    const user = await requireUser();
    const t = await getTranslations("accountSecurity");
    const parsed = switchInput.safeParse(input);
    if (!parsed.success) return { error: t("errors.unreadable") };
    const blocked = await newDeviceRefusal(user);
    if (blocked) return localized({ error: blocked });

    if (parsed.data.on) {
        const keys = await prisma.passkey.count({ where: { userId: user.id, disabledAt: null } });
        if (keys < ADVANCED_PROTECTION_MIN_PASSKEYS) {
            return { error: t("advanced.needsKeys", { count: ADVANCED_PROTECTION_MIN_PASSKEYS }) };
        }
    } else if (!(await sessionOpenedWithPasskey(user.sessionId))) {
        return { error: t("advanced.leaveNeedsPasskey") };
    }
    const proved = await proveStepUp(user.id, ADVANCED_PURPOSE, parsed.data.proof);
    if (proved.error) return localized(proved);

    await setAdvancedProtection(user.id, parsed.data.on);
    await recordAudit({
        actorId: user.id,
        action: parsed.data.on
            ? "account.advanced-protection.enrolled"
            : "account.advanced-protection.left",
        targetType: "user",
        targetId: user.id
    });
    revalidatePath("/account/security", "layout");
    return {};
}

/** Keep Polar and the agents acting for this account off the network, or let them back on. */
export async function setPolarLockdownAction(input: unknown): Promise<ActionResult> {
    const user = await requireUser();
    const t = await getTranslations("accountSecurity");
    const parsed = switchInput.safeParse(input);
    if (!parsed.success) return { error: t("errors.unreadable") };
    const blocked = await newDeviceRefusal(user);
    if (blocked) return localized({ error: blocked });

    const proved = await proveStepUp(user.id, ADVANCED_PURPOSE, parsed.data.proof);
    if (proved.error) return localized(proved);

    await setPolarLockdown(user.id, parsed.data.on);
    await recordAudit({
        actorId: user.id,
        action: parsed.data.on ? "account.polar-lockdown.on" : "account.polar-lockdown.off",
        targetType: "user",
        targetId: user.id
    });
    revalidatePath("/account/security", "layout");
    return {};
}
