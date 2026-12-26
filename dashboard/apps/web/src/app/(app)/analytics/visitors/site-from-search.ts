/**
 * Which site a visitors page is about: the address names it, and a bare link falls
 * back to the site last open - the same rule every Analytics section follows. The
 * site is only a request here; each read resolves it against the reader.
 */

import { cookies } from "next/headers";
import { userHasManage } from "@/lib/session";
import { requireInstalledApp } from "@/lib/apps/require-installed";
import { requireAnalyticsReader, seesPolarisSite } from "../reader";
import { isAnalyticsScope, type AnalyticsScope } from "../site-catalog";
import { ANALYTICS_SITE_COOKIE, parseSiteCookie } from "../analytics-tabs";

export interface VisitorsSearch {
    scope?: string;
    id?: string;
}

export async function siteFromSearch(searchParams: Promise<VisitorsSearch>): Promise<{ scope: AnalyticsScope; siteId: string }> {
    const { scope, id } = await searchParams;
    const { user } = await requireAnalyticsReader();
    await requireInstalledApp("analytics", user);
    const canOperate = await userHasManage(user, "system.manage");
    const seesPolaris = await seesPolarisSite(user.id, canOperate);
    const remembered = scope ? null : parseSiteCookie((await cookies()).get(ANALYTICS_SITE_COOKIE)?.value);
    const named = scope ?? remembered?.scope;
    const requested = isAnalyticsScope(named) ? named : null;
    let kind: AnalyticsScope = requested ?? (canOperate ? "polaris" : "application");
    if (!seesPolaris && kind === "polaris") kind = "application";
    const siteId = (id ?? (requested === remembered?.scope ? remembered?.id : "") ?? "").trim().slice(0, 64);
    return { scope: kind, siteId };
}
