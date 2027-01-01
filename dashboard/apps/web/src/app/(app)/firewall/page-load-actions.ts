"use server";

/** What a scope's pages load from other sites, and saying which of it belongs there. */

import { z } from "zod";
import type { Prisma } from "@polaris/db";
import { requirePermission } from "@/lib/session";
import { assertScopeOwner } from "@/lib/waf-service";
import { getTranslations } from "@/lib/i18n/request";
import { servicesOfScope } from "@/lib/deploy/direct-port";
import { WAF_SCOPE_TYPES, type WafScopeType } from "@polaris/core";
import { acceptPageLoads, listPageLoads, type PageLoadRow } from "@/lib/page-loads";

const scopeSchema = z.object({
    scopeType: z.enum(WAF_SCOPE_TYPES),
    scopeId: z.string().trim().max(64)
});
const acceptSchema = scopeSchema.extend({
    /** Null is every one. */
    ids: z.array(z.string().uuid()).min(1).max(500).nullable()
});

interface Scope {
    readonly scopeType: WafScopeType;
    readonly scopeId: string;
}

/** The services of the scope, once the caller is known to be allowed it. */
async function servicesFor({ scopeType, scopeId }: Scope): Promise<Prisma.ApplicationWhereInput> {
    const user = await requirePermission("deploy.manage");
    const operator = scopeType === "global" || scopeType === "polaris";
    if (operator) await requirePermission("system.manage");
    await assertScopeOwner(user.id, scopeType, scopeId);
    return (
        (await servicesOfScope(scopeType, scopeId, operator ? null : user.id)) ?? { id: { in: [] } }
    );
}

export async function getPageLoadsAction(
    input: Scope
): Promise<{ rows?: PageLoadRow[]; error?: string }> {
    const parsed = scopeSchema.safeParse(input);
    const t = await getTranslations("firewall");
    if (!parsed.success) return { error: t("errors.load") };
    return { rows: await listPageLoads(await servicesFor(parsed.data)) };
}

export async function acceptPageLoadsAction(
    input: Scope & { ids: string[] | null }
): Promise<{ error?: string }> {
    const parsed = acceptSchema.safeParse(input);
    const t = await getTranslations("firewall");
    if (!parsed.success) return { error: t("errors.save") };
    await acceptPageLoads(await servicesFor(parsed.data), parsed.data.ids);
    return {};
}
