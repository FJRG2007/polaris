"use server";

/**
 * The account's own session limits and new-device rule. Within what the
 * instance and the account's organizations set, never past it: a value looser
 * than one inherited is refused by field, not quietly capped. Loosening the
 * account's own choice asks for a fresh proof, like lowering its profile.
 */

import * as core from "@polaris/core";
import { revalidatePath } from "next/cache";
import { requireUser } from "@/lib/session";
import { Prisma, prisma } from "@polaris/db";
import { recordAudit } from "@/lib/audit-service";
import { stepUpRefusal } from "@/lib/step-up-gate";
import { getTranslations } from "@/lib/i18n/request";
import { newDeviceRefusal } from "@/lib/device-grace";
import { localized } from "../security/action-messages";
import { accountSessionLimits, inheritedSessionLimits } from "@/lib/session-limits";

export type SessionLimitsResult = { error?: string; ok?: string; stepUp?: boolean };

export async function saveAccountSessionLimitsAction(input: unknown): Promise<SessionLimitsResult> {
    const user = await requireUser();
    const t = await getTranslations("components");
    const blocked = await newDeviceRefusal(user);
    if (blocked) return localized({ error: blocked });
    const parsed = core.sessionLimitLayerInputSchema.safeParse(input);
    if (!parsed.success) return { error: t("sessionLimits.errors.checkForm") };
    const next = parsed.data;
    const [inherited, previous] = await Promise.all([
        inheritedSessionLimits("account", { userId: user.id, isAdmin: user.isAdmin }),
        accountSessionLimits(user.id)
    ]);
    if (core.looserThanInherited(next, inherited).length > 0)
        return { error: t("sessionLimits.errors.looser") };
    if (JSON.stringify(previous) === JSON.stringify(next)) return { ok: t("sessionLimits.saved") };
    const lowering = core.lowersSessionLimits(previous, next);
    if (lowering) {
        const unproved = await stepUpRefusal(user, "account-profile");
        if (unproved) return unproved;
    }
    const stored = core.layerSetsAnything(next) ? (next as Prisma.InputJsonObject) : Prisma.DbNull;
    await prisma.userSecurity.upsert({
        where: { userId: user.id },
        create: { userId: user.id, sessionLimits: stored },
        update: { sessionLimits: stored }
    });
    await recordAudit({
        actorId: user.id,
        action: "account.session-limits.updated",
        metadata: { before: previous, after: next, ...(lowering ? { lowered: true } : {}) }
    });
    revalidatePath("/account/access");
    return { ok: t("sessionLimits.saved") };
}
