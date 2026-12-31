"use server";

/**
 * What the project frame and the deployments list say without being asked: the
 * glance over each environment, and whether a service's live release is behind
 * its branch. Both are reading the project, so they ask for no more than that.
 */

import { z } from "zod";
import { requirePermission } from "@/lib/session";
import { requireApplicationAccess, requireDatabaseAccess } from "@/lib/deploy-project-access";
import { deployFreshness, type DeployFreshness } from "@/lib/deploy/freshness";
import { imageUpdateOf } from "@/lib/deploy/update-scan";
import { crashOf, type CrashView } from "@/lib/service-crashes/service";
import { readerProjectGlance, type EnvironmentGlance } from "@/lib/deploy/project-glance";
import { attentionOverview, type AttentionOverview } from "@/lib/deploy/attention-overview";
import { scopeOrgIdFor } from "@/lib/workspace-scope";

const idSchema = z.string().trim().min(1).max(100);

export async function deployFreshnessAction(applicationId: string): Promise<DeployFreshness | null> {
    const user = await requirePermission("deploy.read");
    const parsed = idSchema.safeParse(applicationId);
    if (!parsed.success) return null;
    try {
        await requireApplicationAccess(parsed.data, user.id, "project.read");
        return await deployFreshness(parsed.data);
    } catch {
        return null;
    }
}

/** A newer image published behind the tag a service runs, as the last updates
 *  scan found it. */
export async function imageUpdateAction(
    applicationId: string
): Promise<{ image: string; checkedAt: string } | null> {
    const user = await requirePermission("deploy.read");
    const parsed = idSchema.safeParse(applicationId);
    if (!parsed.success) return null;
    try {
        await requireApplicationAccess(parsed.data, user.id, "project.read");
        return await imageUpdateOf(parsed.data);
    } catch {
        return null;
    }
}

/** The spell of going down a service or database is in, or null while it is fine. The
 *  line it printed only goes to somebody who may read its logs. */
export async function crashAction(kind: string, id: string): Promise<CrashView | null> {
    const user = await requirePermission("deploy.read");
    const parsed = z
        .object({ kind: z.enum(["application", "database"]), id: z.string().uuid() })
        .safeParse({ kind, id });
    if (!parsed.success) return null;
    const reaches = parsed.data.kind === "database" ? requireDatabaseAccess : requireApplicationAccess;
    try {
        await reaches(parsed.data.id, user.id, "project.read");
        const readsLogs = await reaches(parsed.data.id, user.id, "logs.read").then(
            () => true,
            () => false
        );
        return await crashOf(parsed.data.kind, parsed.data.id, readsLogs);
    } catch {
        return null;
    }
}

/** What needs a look in any project on the open shelf. */
export async function attentionOverviewAction(): Promise<AttentionOverview> {
    const user = await requirePermission("deploy.read");
    return attentionOverview(user.id, await scopeOrgIdFor(user.id));
}

/** The project frame's glance, re-read after something in it changed. */
export async function projectGlanceAction(projectId: string): Promise<Record<string, EnvironmentGlance> | null> {
    const user = await requirePermission("deploy.read");
    const parsed = idSchema.safeParse(projectId);
    if (!parsed.success) return null;
    try {
        return await readerProjectGlance(parsed.data, user.id);
    } catch {
        return null;
    }
}
