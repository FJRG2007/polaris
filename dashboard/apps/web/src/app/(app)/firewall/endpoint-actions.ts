"use server";

/** The addresses a service's own traffic says it has and its list does not. */

import { z } from "zod";
import { prisma } from "@polaris/db";
import { requirePermission } from "@/lib/session";
import { assertScopeOwner } from "@/lib/waf-service";
import { getTranslations } from "@/lib/i18n/request";
import type { SuggestedEndpoint, WafEndpoint } from "@polaris/core";
import { applicationRequests, hostRequests } from "@/lib/deploy-service";
import { suggestEndpoints, wafEndpointSchema, WAF_ENDPOINTS_MAX } from "@polaris/core";

/** Most suggestions sent to the screen: more than a list can take is no use to it. */
const SHOWN = WAF_ENDPOINTS_MAX;

const inputSchema = z.object({
    scopeType: z.enum(["application", "site"]),
    scopeId: z.string().trim().min(1).max(64),
    /** What the screen holds, which may be ahead of what is saved. */
    listed: z.array(wafEndpointSchema).max(WAF_ENDPOINTS_MAX)
});

export async function suggestEndpointsAction(input: {
    scopeType: "application" | "site";
    scopeId: string;
    listed: WafEndpoint[];
}): Promise<{ found?: SuggestedEndpoint[]; error?: string }> {
    const user = await requirePermission("deploy.manage");
    const t = await getTranslations("firewall");
    const parsed = inputSchema.safeParse(input);
    if (!parsed.success) return { error: t("endpoints.errors.traffic") };
    const { scopeType, scopeId, listed } = parsed.data;
    try {
        await assertScopeOwner(user.id, scopeType, scopeId);
        let seen;
        if (scopeType === "application") seen = await applicationRequests(scopeId, user.id);
        else {
            const site = await prisma.protectedSite.findUnique({
                where: { id: scopeId },
                select: { hostname: true }
            });
            seen = site ? await hostRequests(site.hostname) : [];
        }
        return { found: suggestEndpoints(seen, listed).slice(0, SHOWN) };
    } catch (caught) {
        console.error("[firewall] a service's traffic could not be read:", caught);
        return { error: t("endpoints.errors.traffic") };
    }
}
