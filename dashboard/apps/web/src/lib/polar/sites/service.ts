/**
 * Published sites: their versions, who may open them and their visits. Every
 * change is asked by the owner's id in the `where`, never checked after.
 *
 * Server-only.
 */

import * as rules from "./rules";
import { prisma } from "@polaris/db";
import { randomBytes } from "node:crypto";
import { memberOrgIds } from "@/lib/orgs/org-service";

export type SiteRefusal = "not_found" | "too_many" | "not_remixable" | "confirm" | "busy";

export interface SiteSummary {
    readonly id: string;
    readonly slug: string;
    readonly title: string;
    readonly audience: rules.SiteAudience;
    readonly published: boolean;
    readonly visits: number;
    readonly updatedAt: string;
}

export interface SiteDetail extends SiteSummary {
    readonly remixable: boolean;
    readonly latestVersion: number;
    readonly publishedVersion: number | null;
    readonly people: { id: string; name: string }[];
    readonly versions: { version: number; note: string; createdAt: string }[];
    /** Visits a day, oldest first, the last 30 days that had any. */
    readonly days: { day: string; visits: number }[];
    /** Whether the reader may share it beyond themselves. */
    readonly canPublish: boolean;
}

const SUMMARY = {
    id: true,
    slug: true,
    title: true,
    audience: true,
    visits: true,
    updatedAt: true,
    publishedVersion: true
} as const;

function summary(row: {
    id: string;
    slug: string;
    title: string;
    audience: string;
    visits: number;
    updatedAt: Date;
    publishedVersion: number | null;
}): SiteSummary {
    return {
        id: row.id,
        slug: row.slug,
        title: row.title,
        audience: row.audience as rules.SiteAudience,
        published: row.publishedVersion !== null,
        visits: row.visits,
        updatedAt: row.updatedAt.toISOString()
    };
}

export async function listSites(ownerId: string): Promise<SiteSummary[]> {
    const rows = await prisma.polarSite.findMany({
        where: { ownerId },
        orderBy: { updatedAt: "desc" },
        take: rules.SITES_MAX,
        select: SUMMARY
    });
    return rows.map(summary);
}

export async function siteDetail(
    ownerId: string,
    id: string,
    canPublish: boolean
): Promise<SiteDetail | null> {
    const site = await prisma.polarSite.findFirst({
        where: { id, ownerId },
        select: {
            ...SUMMARY,
            remixable: true,
            latestVersion: true,
            people: { select: { userId: true }, take: rules.SITE_PEOPLE_MAX },
            versions: {
                orderBy: { version: "desc" },
                take: rules.SITE_VERSIONS_KEPT,
                select: { version: true, note: true, createdAt: true }
            },
            days: { orderBy: { day: "desc" }, take: 30, select: { day: true, visits: true } }
        }
    });
    if (!site) return null;
    const names = site.people.length
        ? await prisma.user.findMany({
              where: { id: { in: site.people.map((person) => person.userId) } },
              select: { id: true, name: true }
          })
        : [];
    return {
        ...summary(site),
        remixable: site.remixable,
        latestVersion: site.latestVersion,
        publishedVersion: site.publishedVersion,
        people: names,
        versions: site.versions.map((row) => ({
            version: row.version,
            note: row.note,
            createdAt: row.createdAt.toISOString()
        })),
        days: site.days
            .reverse()
            .map((row) => ({ day: row.day.toISOString().slice(0, 10), visits: row.visits })),
        canPublish
    };
}

export async function hasRoom(ownerId: string): Promise<boolean> {
    return (await prisma.polarSite.count({ where: { ownerId } })) < rules.SITES_MAX;
}

/** A new draft, open to its owner alone. */
export async function createSite(
    ownerId: string,
    input: { title: string; html: string; note: string; remixOfId?: string }
): Promise<string> {
    const title = input.title.trim().slice(0, rules.SITE_TITLE_MAX) || "Site";
    const site = await prisma.polarSite.create({
        data: {
            ownerId,
            slug: rules.siteSlug(title, randomBytes(5).toString("hex")),
            title,
            remixOfId: input.remixOfId ?? null,
            versions: { create: { version: 1, html: input.html, note: input.note } }
        },
        select: { id: true }
    });
    return site.id;
}

export async function versionHtml(siteId: string, version: number): Promise<string | null> {
    const row = await prisma.polarSiteVersion.findUnique({
        where: { siteId_version: { siteId, version } },
        select: { html: true }
    });
    return row?.html ?? null;
}

/**
 * The newest version after `from`, refused as busy when another tab added one
 * meanwhile. A published site keeps showing the version that was published.
 */
export async function addVersion(
    ownerId: string,
    id: string,
    from: number,
    input: { html: string; note: string }
): Promise<SiteRefusal | null> {
    const next = from + 1;
    const title = rules.siteTitle(input.html);
    return prisma.$transaction(async (tx) => {
        const moved = await tx.polarSite.updateMany({
            where: { id, ownerId, latestVersion: from },
            data: { latestVersion: next, ...(title ? { title } : {}) }
        });
        if (moved.count === 0) return "busy";
        await tx.polarSiteVersion.create({ data: { siteId: id, version: next, ...input } });
        const site = await tx.polarSite.findUnique({
            where: { id },
            select: { publishedVersion: true }
        });
        await tx.polarSiteVersion.deleteMany({
            where: {
                siteId: id,
                version: { lte: next - rules.SITE_VERSIONS_KEPT, not: site?.publishedVersion ?? 0 }
            }
        });
        return null;
    });
}

/** Puts the newest version where `audience` says. */
export async function publishSite(
    ownerId: string,
    id: string,
    input: {
        audience: rules.SiteAudience;
        people: readonly string[];
        remixable: boolean;
        confirmPublic: boolean;
    }
): Promise<SiteRefusal | null> {
    if (input.audience === "public" && !input.confirmPublic) return "confirm";
    const site = await prisma.polarSite.findFirst({
        where: { id, ownerId },
        select: { latestVersion: true }
    });
    if (!site) return "not_found";
    const invited =
        input.audience === "people"
            ? await prisma.user.findMany({
                  where: { id: { in: [...input.people], not: ownerId } },
                  select: { id: true }
              })
            : [];
    await prisma.$transaction([
        prisma.polarSitePerson.deleteMany({ where: { siteId: id } }),
        prisma.polarSitePerson.createMany({
            data: invited.map((user) => ({ siteId: id, userId: user.id }))
        }),
        prisma.polarSite.update({
            where: { id },
            data: {
                audience: input.audience,
                remixable: input.remixable && input.audience !== "private",
                publishedVersion: site.latestVersion,
                publishedAt: new Date()
            }
        })
    ]);
    return null;
}

export async function takeDownSite(ownerId: string, id: string): Promise<SiteRefusal | null> {
    const done = await prisma.polarSite.updateMany({
        where: { id, ownerId },
        data: { publishedVersion: null, publishedAt: null, remixable: false }
    });
    return done.count === 0 ? "not_found" : null;
}

export async function deleteSite(ownerId: string, id: string): Promise<SiteRefusal | null> {
    const done = await prisma.polarSite.deleteMany({ where: { id, ownerId } });
    return done.count === 0 ? "not_found" : null;
}

export interface OpenedSite {
    readonly id: string;
    readonly html: string;
    readonly owner: boolean;
    readonly remixable: boolean;
    readonly title: string;
}

/**
 * The page at `slug` as `userId` may see it: its published version, or for the
 * owner the version asked for (the preview). Null when there is none for them,
 * which reads the same as no site at all.
 */
export async function openSite(
    slug: string,
    userId: string | null,
    version: number | null
): Promise<OpenedSite | null> {
    const site = await prisma.polarSite.findUnique({
        where: { slug },
        select: {
            id: true,
            ownerId: true,
            title: true,
            audience: true,
            remixable: true,
            latestVersion: true,
            publishedVersion: true,
            owner: { select: { bannedAt: true, disabledAt: true } }
        }
    });
    // What a suspended account put online goes with it.
    if (!site || site.owner.bannedAt || site.owner.disabledAt) return null;
    const owner = userId === site.ownerId;
    const signedIn = userId !== null;
    const invited =
        !owner && userId !== null && site.audience === "people"
            ? (await prisma.polarSitePerson.count({ where: { siteId: site.id, userId } })) > 0
            : false;
    let sharesOrganization = false;
    if (!owner && userId !== null && site.audience === "organization") {
        const [mine, theirs] = await Promise.all([memberOrgIds(userId), memberOrgIds(site.ownerId)]);
        sharesOrganization = mine.some((org) => theirs.includes(org));
    }
    if (!rules.mayOpenSite(site, { owner, signedIn, invited, sharesOrganization })) return null;
    const shown = owner
        ? (version ?? site.publishedVersion ?? site.latestVersion)
        : site.publishedVersion;
    const html = shown === null ? null : await versionHtml(site.id, shown);
    if (html === null) return null;
    return { id: site.id, html, owner, remixable: site.remixable, title: site.title };
}

export async function countVisit(siteId: string): Promise<void> {
    const day = new Date(new Date().toISOString().slice(0, 10));
    await prisma.$transaction([
        // Raw so `updatedAt` is left alone: a visit is not a change to the site.
        prisma.$executeRaw`UPDATE "PolarSite" SET "visits" = "visits" + 1 WHERE "id" = ${siteId}::uuid`,
        prisma.polarSiteDay.upsert({
            where: { siteId_day: { siteId, day } },
            create: { siteId, day, visits: 1 },
            update: { visits: { increment: 1 } }
        })
    ]);
}

/** A copy of a shared site, as a draft of one's own. */
export async function remixSite(
    userId: string,
    slug: string
): Promise<{ id: string } | { refusal: "not_found" | "not_remixable" | "too_many" }> {
    const opened = await openSite(slug, userId, null);
    if (!opened) return { refusal: "not_found" };
    if (!opened.owner && !opened.remixable) return { refusal: "not_remixable" };
    if (!(await hasRoom(userId))) return { refusal: "too_many" };
    const id = await createSite(userId, {
        title: opened.title,
        html: opened.html,
        note: "",
        remixOfId: opened.id
    });
    return { id };
}
