"use server";

/**
 * Polar's lockdown mode: the switch an owner turns on when they want the
 * account harder to trick. Advanced protection, which used to be switched here,
 * is part of the security profile now (profile-actions.ts).
 *
 * It costs the account's strongest proof in each direction. Turning it off is
 * what an attacker holding a session would do first, so "off" is proved the
 * same way as "on".
 */

import { z } from "zod";
import { revalidatePath } from "next/cache";
import { requireUser } from "@/lib/session";
import { localized } from "./action-messages";
import { ADVANCED_PURPOSE } from "./advanced-purpose";
import { recordAudit } from "@/lib/audit-service";
import { getTranslations } from "@/lib/i18n/request";
import { newDeviceRefusal } from "@/lib/device-grace";
import { anyStepUpProofSchema, proveStepUp } from "@/lib/step-up";
import { setPolarLockdown } from "@polaris/auth";

type ActionResult = { error?: string };

const switchInput = z.object({ on: z.boolean(), proof: anyStepUpProofSchema });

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
