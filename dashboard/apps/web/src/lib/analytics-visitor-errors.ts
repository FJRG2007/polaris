/**
 * The errors one visitor ran into. The site and its error reports know people by what
 * the application calls them, so the two meet on that id or on the email.
 *
 * Only the reports of the site's own project are read: another application's "1" is
 * somebody else.
 */

import { prisma } from "@polaris/db";
import { userKeyOf } from "@polaris/core";
import { sessionCan } from "@/lib/session";
import { userHash } from "@/lib/telemetry/store";
import { grantedSubjects } from "@/lib/access/grants";

const SHOWN = 10;
/** The ids of visitors merged into one, at most. */
const IDS = 20;

export interface VisitorError {
    readonly id: string;
    readonly projectId: string;
    readonly title: string;
    readonly status: string;
    /** When it first happened to them. */
    readonly at: string;
}

type Reader = Parameters<typeof sessionCan>[0] & { readonly isAdmin: boolean };

/** The site's error reports this reader may open, or null: seeing a site's traffic is
 *  not seeing its errors. */
async function readableProject(
    reader: Reader,
    site: { readonly scopeType: string; readonly scopeId: string }
): Promise<string | null> {
    if (site.scopeType === "external") return null;
    let where: { system: true } | { deployProjectId: string } = { system: true };
    if (site.scopeType === "application") {
        const application = await prisma.application.findUnique({
            where: { id: site.scopeId },
            select: { environment: { select: { projectId: true } } }
        });
        if (!application) return null;
        where = { deployProjectId: application.environment.projectId };
    }
    const project = await prisma.telemetryProject.findFirst({
        where,
        select: { id: true, ownerId: true }
    });
    if (!project) return null;
    const [manages, held] = await Promise.all([
        sessionCan(reader, "deploy.manage"),
        grantedSubjects(reader.id, "telemetry.project")
    ]);
    const own = manages && (reader.isAdmin || project.ownerId === reader.id);
    return own || held.has(project.id) ? project.id : null;
}

/** Null when there is nothing this reader may be told, an empty list when nothing broke. */
export async function visitorErrors(
    reader: Reader,
    site: { readonly id: string; readonly scopeType: string; readonly scopeId: string },
    visitor: {
        readonly id: string;
        readonly distinctId: string | null;
        readonly email: string | null;
    }
): Promise<readonly VisitorError[] | null> {
    const projectId = await readableProject(reader, site);
    if (!projectId) return null;
    const visits = await prisma.analyticsSession.findMany({
        where: { siteId: site.id, visitorId: visitor.id, distinctId: { not: null } },
        distinct: ["distinctId"],
        select: { distinctId: true },
        take: IDS
    });
    const ids = [visitor.distinctId, ...visits.map((visit) => visit.distinctId)];
    const keys = [...ids.map((id) => userKeyOf({ id })), userKeyOf({ email: visitor.email })];
    const hashes = [...new Set(keys.filter((key): key is string => key !== null))].map(userHash);
    if (hashes.length === 0) return null;
    const rows = await prisma.telemetryIssueUser.findMany({
        where: { userHash: { in: hashes }, issue: { projectId } },
        orderBy: { at: "desc" },
        // One error can name them twice, by id and by email.
        distinct: ["issueId"],
        take: SHOWN,
        select: { at: true, issue: { select: { id: true, title: true, status: true } } }
    });
    return rows.map(({ at, issue }) => ({ ...issue, projectId, at: at.toISOString() }));
}
