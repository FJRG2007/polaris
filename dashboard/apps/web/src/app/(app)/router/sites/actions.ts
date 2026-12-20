"use server";

/**
 * What the sites screen and the site switcher ask for and change. An
 * administrator's alone, like the rest of the Router app.
 */

import { z } from "zod";
import { requireAdmin } from "@/lib/session";
import { recordAudit } from "@/lib/audit-service";
import { getTranslations } from "@/lib/i18n/request";
import * as service from "@/lib/router/sites-service";
import { SiteRefusal, routerRefSchema, siteNameSchema } from "@/lib/router/sites";

type Result<T = object> = { error: string } | ({ error?: undefined } & T);

const idSchema = z.string().uuid();
const createSchema = z.object({ name: siteNameSchema });
const renameSchema = z.object({ id: idSchema, name: siteNameSchema });
const removeSchema = z.object({ id: idSchema, into: idSchema });
const moveSchema = z.object({ ref: routerRefSchema, siteId: idSchema });

async function failed(error: unknown): Promise<{ error: string }> {
    const t = await getTranslations("router");
    if (error instanceof SiteRefusal) return { error: t(`sites.errors.${error.code}`) };
    if (error instanceof z.ZodError) return { error: t("sites.errors.invalid") };
    console.error("polaris: a router sites action failed:", error);
    return { error: t("errors.generic") };
}

async function homeName(): Promise<string> {
    return (await getTranslations("router"))("sites.home");
}

export async function readSitesAction(): Promise<Result<service.SitesView>> {
    const user = await requireAdmin();
    try {
        return await service.readSitesView(user.id, await homeName());
    } catch (error) {
        return failed(error);
    }
}

export async function createSiteAction(
    input: unknown
): Promise<Result<{ siteId: string; view: service.SitesView }>> {
    const user = await requireAdmin();
    try {
        const { name } = createSchema.parse(input);
        const { site, view } = await service.createSite(user.id, await homeName(), name);
        await recordAudit({
            actorId: user.id,
            action: "router.site.create",
            targetType: "router-site",
            targetId: site.id
        });
        return { siteId: site.id, view };
    } catch (error) {
        return failed(error);
    }
}

export async function renameSiteAction(input: unknown): Promise<Result<service.SitesView>> {
    const user = await requireAdmin();
    try {
        const { id, name } = renameSchema.parse(input);
        const view = await service.renameSite(user.id, await homeName(), id, name);
        await recordAudit({
            actorId: user.id,
            action: "router.site.rename",
            targetType: "router-site",
            targetId: id
        });
        return view;
    } catch (error) {
        return failed(error);
    }
}

export async function removeSiteAction(input: unknown): Promise<Result<service.SitesView>> {
    const user = await requireAdmin();
    try {
        const { id, into } = removeSchema.parse(input);
        const view = await service.removeSite(user.id, await homeName(), id, into);
        await recordAudit({
            actorId: user.id,
            action: "router.site.remove",
            targetType: "router-site",
            targetId: id
        });
        return view;
    } catch (error) {
        return failed(error);
    }
}

export async function moveRouterAction(input: unknown): Promise<Result<service.SitesView>> {
    const user = await requireAdmin();
    try {
        const { ref, siteId } = moveSchema.parse(input);
        const view = await service.moveRouter(user.id, await homeName(), ref, siteId);
        await recordAudit({
            actorId: user.id,
            action: "router.site.move",
            targetType: "router-site",
            targetId: siteId,
            metadata: { router: ref }
        });
        return view;
    } catch (error) {
        return failed(error);
    }
}
