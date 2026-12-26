/**
 * What one reader may do with one site, decided in one place for every action
 * and route in Analytics - kept out of the action module so it is not itself an
 * action a browser could call.
 *
 * Three levels, each including the one below:
 * - `view`: the numbers, the visits and the saved reports. Anybody who can see
 *   the service, or who was handed its site to view.
 * - `edit`: also the tracker, its key, the reports, what the site ignores and
 *   wiping its history. Whoever configures the service, or was handed the site
 *   to edit.
 * - `own`: also handing the site to somebody else. Whoever configures the
 *   service - a grant is never passed on by the person it was given to.
 *
 * Polaris's own traffic is an operator's: it includes who is reaching the
 * dashboard, which is not a project member's to read. An operator may still hand
 * it to somebody (granted under its site record's id), who then reads it at the
 * level given and can never pass it on.
 *
 * A limit (`scopeFor`) is the ceiling over all of that: somebody limited to
 * some sites reaches those and no others, with the features listed for each.
 *
 * A site somebody runs elsewhere (`external`) is owned by whoever added it, and
 * by an operator; anybody else reaches it only when it was shared with them.
 */

import { prisma } from "@polaris/db";
import { scopeFor } from "@polaris/auth";
import { grantedSubjects } from "@/lib/access/grants";
import { visibleApplication } from "@/lib/deploy-service";
import { requireApplicationAccess } from "@/lib/deploy-project-access";
import {
    ensureAnalyticsSite,
    externalSiteOwner,
    findExternalSite,
    polarisSiteRecordId,
    type AnalyticsScopeType,
    type AnalyticsSiteView
} from "@/lib/analytics-service";

export type SiteLevel = "view" | "edit" | "own";

export interface SiteAccess {
    readonly site: AnalyticsSiteView;
    readonly level: SiteLevel;
    /** Whether the numbers may be taken out: files, the print report, the API. */
    readonly canExport: boolean;
    /** The site was shared with this reader rather than reached through its project. */
    readonly shared: boolean;
}

const RANK: Readonly<Record<SiteLevel, number>> = { view: 0, edit: 1, own: 2 };

/** Whether a level allows what `needed` names. */
export function allows(level: SiteLevel, needed: SiteLevel): boolean {
    return RANK[level] >= RANK[needed];
}

/** What a site is called in a limit on Analytics. */
export function siteScopeKey(scopeType: string, scopeId: string): string {
    return scopeType === "polaris" ? "polaris" : `${scopeType}:${scopeId}`;
}

export async function siteAccess(
    userId: string,
    isOperator: boolean,
    scopeType: AnalyticsScopeType,
    scopeId: string
): Promise<SiteAccess | null> {
    const limit = await scopeFor(userId, "analytics");
    if (!limit) {
        const access = await unlimitedAccess(userId, isOperator, scopeType, scopeId);
        return access && { ...access, canExport: true };
    }
    const features = limit.get(siteScopeKey(scopeType, scopeId));
    if (!features) return null;
    const site = await limitedSite(scopeType, scopeId);
    if (!site) return null;
    const level: SiteLevel = features.has("manage")
        ? "own"
        : features.has("edit")
          ? "edit"
          : "view";
    return { site, level, canExport: features.has("export"), shared: true };
}

/** A site a limit names, without asking how else its reader could reach it. */
async function limitedSite(
    scopeType: AnalyticsScopeType,
    scopeId: string
): Promise<AnalyticsSiteView | null> {
    if (scopeType === "polaris") return polarisSite();
    if (scopeType === "external") return findExternalSite(scopeId);
    const application = await prisma.application.findUnique({
        where: { id: scopeId },
        select: { id: true, name: true }
    });
    return application && applicationSite(application);
}

async function polarisSite(): Promise<AnalyticsSiteView> {
    const { dashboardHosts } = await import("@/lib/domain-edge");
    const hosts = await dashboardHosts().catch(() => [] as string[]);
    return ensureAnalyticsSite(
        "polaris",
        "",
        "Polaris",
        hosts.map((host) => host.toLowerCase())
    );
}

async function applicationSite(application: {
    id: string;
    name: string;
}): Promise<AnalyticsSiteView> {
    const domains = await prisma.domain.findMany({
        where: { applicationId: application.id, enabled: true },
        select: { hostname: true }
    });
    return ensureAnalyticsSite(
        "application",
        application.id,
        application.name,
        domains.map((domain) => domain.hostname.toLowerCase())
    );
}

async function unlimitedAccess(
    userId: string,
    isOperator: boolean,
    scopeType: AnalyticsScopeType,
    scopeId: string
): Promise<Omit<SiteAccess, "canExport"> | null> {
    if (scopeType === "polaris") {
        let held: string | null = null;
        if (!isOperator) {
            const recordId = await polarisSiteRecordId();
            if (!recordId) return null;
            held = (await grantedSubjects(userId, "analytics.site")).get(recordId) ?? null;
            if (!held) return null;
        }
        const site = await polarisSite();
        return isOperator
            ? { site, level: "own", shared: false }
            : { site, level: held === "edit" ? "edit" : "view", shared: true };
    }

    if (scopeType === "external") {
        const owner = externalSiteOwner(scopeId);
        if (!owner) return null;
        const mine = owner === userId.toLowerCase() || isOperator;
        const site = await findExternalSite(scopeId);
        if (!site) return null;
        const held = mine
            ? null
            : ((await grantedSubjects(userId, "analytics.site")).get(site.id) ?? null);
        if (!mine && !held) return null;
        return { site, level: mine ? "own" : held === "edit" ? "edit" : "view", shared: !mine };
    }

    const [visible, held, configurable] = await Promise.all([
        visibleApplication(scopeId, userId),
        grantedSubjects(userId, "analytics.site").then((map) => map.get(scopeId) ?? null),
        requireApplicationAccess(scopeId, userId, "service.configure").then(
            () => true,
            () => false
        )
    ]);
    if (!visible && !held && !configurable) return null;

    const application =
        visible ??
        (await prisma.application.findUnique({
            where: { id: scopeId },
            select: { id: true, name: true }
        }));
    if (!application) return null;
    const site = await applicationSite(application);
    const level: SiteLevel = configurable ? "own" : held === "edit" ? "edit" : "view";
    return { site, level, shared: !visible && !configurable };
}
