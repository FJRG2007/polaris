"use server";

/**
 * Plan usage of the signed-in person's own AI accounts, and the Codex reset.
 *
 * Nobody reads another account's: the accounts are found by the session's own
 * user, never by an id the request names, and somebody viewing as another
 * person reads nothing.
 */

import { z } from "zod";
import { requireUser } from "@/lib/session";
import { polarAccessFor } from "@/lib/polar/access";
import { rateLimit } from "@/lib/rate-limit-service";
import { getTranslations } from "@/lib/i18n/request";
import { planUsageFor, redeemCodexReset, type RedeemOutcome } from "@/lib/polar/plan-usage/service";
import type { PlanAccountUsage } from "@/lib/polar/plan-usage/shape";

async function caller() {
    const user = await requireUser();
    if (user.viewingAs) return null;
    const access = await polarAccessFor(user.id);
    return access.use ? user : null;
}

const loadSchema = z.object({ refresh: z.boolean() });

export async function loadPlanUsageAction(
    input: unknown
): Promise<{ accounts?: PlanAccountUsage[]; error?: string }> {
    const t = await getTranslations("polar");
    const user = await caller();
    if (!user) return { error: t("routing.errors.noAccess") };
    const parsed = loadSchema.safeParse(input);
    const force = parsed.success && parsed.data.refresh;
    // A held-down refresh button reads what is stored.
    const allowed = force ? (await rateLimit(`polar-plan-usage:${user.id}`, 6, 60_000)).ok : false;
    return { accounts: await planUsageFor(user.id, { force: allowed }) };
}

const redeemSchema = z.object({ accountId: z.string().uuid(), key: z.string().uuid() });

export async function redeemCodexResetAction(
    input: unknown
): Promise<{ outcome?: RedeemOutcome; error?: string }> {
    const t = await getTranslations("polar");
    const user = await caller();
    const parsed = redeemSchema.safeParse(input);
    if (!user || !parsed.success) return { error: t("routing.errors.noAccess") };
    if (!(await rateLimit(`polar-plan-reset:${user.id}`, 6, 60_000)).ok)
        return { error: t("planUsage.reset.failed") };
    return { outcome: await redeemCodexReset(user.id, parsed.data.accountId, parsed.data.key) };
}
