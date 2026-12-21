"use server";

/**
 * Protected-site server actions. The caller is checked once here (`deploy.manage`, the
 * permission the rest of Firewall asks); every row read or written is filtered by the
 * caller's id in `site-service`, so a site id from somebody else answers "not found".
 */

import { z } from "zod";
import { getTranslations } from "@/lib/i18n/request";
import { requirePermission } from "@/lib/session";
import {
    SITE_MODES,
    SITE_STEPS,
    protectedSiteInputSchema,
    siteProgress,
    stepReachable
} from "@/lib/firewall/protected-site";
import type { ConnectorStatus } from "@/lib/firewall/site-connector";
import * as service from "@/lib/firewall/site-service";

export type SiteActionResult<T extends object = object> =
    | ({ ok: true } & T)
    | { ok: false; error: string };

async function refusal(caught: unknown): Promise<string> {
    const t = await getTranslations("firewall");
    if (caught instanceof service.SiteRefusal) return t(`sites.errors.${caught.code}`);
    console.error("polaris: a protected site action failed:", caught);
    return t("sites.errors.generic");
}

const siteIdSchema = z.string().uuid();

/** Add a site, reached by a DNS record or through a connector on the origin. */
export async function createSiteAction(
    input: z.input<typeof protectedSiteInputSchema>
): Promise<SiteActionResult<{ id: string; mode: (typeof SITE_MODES)[number] }>> {
    const user = await requirePermission("deploy.manage");
    try {
        const site = await service.createSite(user.id, input);
        return { ok: true, id: site.id, mode: site.mode as (typeof SITE_MODES)[number] };
    } catch (caught) {
        return { ok: false, error: await refusal(caught) };
    }
}

const checkSchema = z.object({ id: siteIdSchema, step: z.enum(SITE_STEPS) });

/** What a check found, for the panel: the step's verdict and the code behind a no. */
export interface SiteCheckView {
    readonly done: boolean;
    readonly detail: string | null;
    readonly current: (typeof SITE_STEPS)[number];
    readonly state: "setup" | "live" | "off";
    /** The connector's live state, for the connector step. */
    readonly connector?: ConnectorStatus;
}

export async function checkSiteAction(
    input: z.input<typeof checkSchema>
): Promise<SiteActionResult<{ check: SiteCheckView }>> {
    const user = await requirePermission("deploy.manage");
    const parsed = checkSchema.safeParse(input);
    if (!parsed.success) return { ok: false, error: await refusal(new service.SiteRefusal("invalid")) };
    try {
        let status: ConnectorStatus | undefined;
        let site;
        if (parsed.data.step === "connector") {
            const current = await service.getSite(user.id, parsed.data.id);
            if (!stepReachable(siteProgress(current), "connector")) throw new service.SiteRefusal("order");
            const checked = await service.checkConnector(user.id, current);
            site = checked.site;
            status = checked.status;
        } else {
            site = await service.checkSite(user.id, parsed.data.id, parsed.data.step);
        }
        const progress = siteProgress(site);
        const detail =
            parsed.data.step === "dns"
                ? site.dnsDetail
                : parsed.data.step === "certificate"
                  ? site.certDetail
                  : parsed.data.step === "origin"
                    ? site.originDetail
                    : null;
        return {
            ok: true,
            check: {
                done: progress.done[parsed.data.step],
                detail,
                current: progress.current,
                state: progress.state,
                ...(status ? { connector: status } : {})
            }
        };
    } catch (caught) {
        return { ok: false, error: await refusal(caught) };
    }
}

const updateSchema = z.object({
    id: siteIdSchema,
    origin: z.string().max(300).optional(),
    tlsMode: z.enum(["flexible", "full", "strict"]).optional(),
    minTls: z.enum(["1.0", "1.1", "1.2", "1.3"]).optional(),
    enabled: z.boolean().optional()
});

export async function updateSiteAction(
    input: z.input<typeof updateSchema>
): Promise<SiteActionResult> {
    const user = await requirePermission("deploy.manage");
    const parsed = updateSchema.safeParse(input);
    if (!parsed.success) return { ok: false, error: await refusal(new service.SiteRefusal("invalid")) };
    const { id, ...patch } = parsed.data;
    try {
        await service.updateSite(user.id, id, patch);
        return { ok: true };
    } catch (caught) {
        return { ok: false, error: await refusal(caught) };
    }
}

export async function deleteSiteAction(id: string): Promise<SiteActionResult> {
    const user = await requirePermission("deploy.manage");
    const parsed = siteIdSchema.safeParse(id);
    if (!parsed.success) return { ok: false, error: await refusal(new service.SiteRefusal("invalid")) };
    try {
        await service.deleteSite(user.id, parsed.data);
        return { ok: true };
    } catch (caught) {
        return { ok: false, error: await refusal(caught) };
    }
}
