/**
 * Which sites somebody can open in Analytics, for the picker and for an assistant.
 */

import { prisma } from "@polaris/db";
import { scopeFor } from "@polaris/auth";
import { type SiteOption } from "./site-catalog";
import { grantedSubjects } from "@/lib/access/grants";
import { listProjectScopes } from "@/lib/deploy-service";
import { ownedExternalSites } from "@/lib/analytics-service";

/** The services this account reaches through their projects and the sites handed to
 *  it. `lent` is what a reader who does not run services was given, null for one who
 *  does. Polaris's own site is added by whoever asks `seesPolarisSite`. */
export async function siteOptionsFor(
    userId: string,
    lent: ReadonlySet<string> | null
): Promise<SiteOption[]> {
    const limit = await scopeFor(userId, "analytics");
    if (limit) return limitedSiteOptions([...limit.keys()]);
    const held = lent ?? new Set((await grantedSubjects(userId, "analytics.site")).keys());
    const sites: SiteOption[] = [];
    const seen = new Set<string>();
    if (!lent) {
        const projects = await listProjectScopes(userId);
        for (const project of projects) {
            for (const environment of project.environments) {
                for (const application of environment.applications) {
                    seen.add(application.id);
                    sites.push({
                        id: application.id,
                        label: `${project.name} / ${environment.name} / ${application.name}`
                    });
                }
            }
        }
    }
    const external = await externalSiteOptions(userId, held);
    const extra = [...held].filter((id) => !seen.has(id)).slice(0, 500);
    if (extra.length) {
        const rows = await prisma.application.findMany({
            where: { id: { in: extra } },
            orderBy: { name: "asc" },
            select: { id: true, name: true }
        });
        for (const row of rows) sites.push({ id: row.id, label: row.name });
    }
    return [...sites, ...external];
}

/** The sites a limit names, as the picker lists them. Polaris's own is added by
 *  the screens that ask `seesPolarisSite`. */
async function limitedSiteOptions(keys: readonly string[]): Promise<SiteOption[]> {
    const idsOf = (prefix: string) =>
        keys.filter((key) => key.startsWith(prefix)).map((key) => key.slice(prefix.length));
    const [services, external] = await Promise.all([
        prisma.application.findMany({
            where: { id: { in: idsOf("application:") } },
            orderBy: { name: "asc" },
            select: { id: true, name: true }
        }),
        prisma.analyticsSite.findMany({
            where: { scopeType: "external", scopeId: { in: idsOf("external:") } },
            orderBy: { name: "asc" },
            select: { scopeId: true, name: true }
        })
    ]);
    return [
        ...services.map((row) => ({ id: row.id, label: row.name })),
        ...external.map((row) => ({ id: row.scopeId, label: row.name, scope: "external" as const }))
    ];
}

/** The sites run elsewhere this account owns, and the ones shared with it. */
async function externalSiteOptions(
    userId: string,
    held: ReadonlySet<string>
): Promise<SiteOption[]> {
    const owned = await ownedExternalSites(userId);
    const ownedIds = new Set(owned.map((site) => site.scopeId));
    // Shared under the site record's id, which a service id never matches.
    const lentIds = [...held].slice(0, 500);
    const lent = lentIds.length
        ? await prisma.analyticsSite.findMany({
              where: {
                  scopeType: "external",
                  id: { in: lentIds },
                  scopeId: { notIn: [...ownedIds] }
              },
              orderBy: { name: "asc" },
              select: { scopeId: true, name: true }
          })
        : [];
    return [...owned, ...lent].map((site) => ({
        id: site.scopeId,
        label: site.name,
        scope: "external" as const
    }));
}
