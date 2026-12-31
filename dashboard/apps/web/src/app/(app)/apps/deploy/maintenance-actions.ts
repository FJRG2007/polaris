"use server";

/**
 * A service's maintenance page and the words shown when it is down. Both change what
 * every visitor sees, so both are held to managing its domains, and both are audited.
 */

import { revalidatePath } from "next/cache";
import { clientIp } from "@/lib/request-context";
import { requirePermission } from "@/lib/session";
import { failure, firstIssue, reply } from "./reply";
import { recordDeployAudit } from "@/lib/deploy-audit";
import * as maintenance from "@/lib/deploy/maintenance";
import { requireApplicationAccess } from "@/lib/deploy-project-access";
import { serviceMaintenanceSchema, servicePageSchema } from "@polaris/core";

const DEPLOY_PATH = "/apps/deploy";

export async function maintenanceAction(
    applicationId: string
): Promise<
    { error: string } | (maintenance.MaintenanceView & { yourAddress: string | null })
> {
    const user = await requirePermission("deploy.read");
    try {
        await requireApplicationAccess(applicationId, user.id, "project.read");
        const [view, address] = await Promise.all([
            maintenance.readMaintenance(applicationId),
            clientIp()
        ]);
        return { ...view, yourAddress: address ?? null };
    } catch (caught) {
        return { error: await failure(caught, "maintenance.readFailed") };
    }
}

export async function saveMaintenanceAction(
    applicationId: string,
    input: unknown
): Promise<{ error?: string; seen?: "on" | "off" | null }> {
    const user = await requirePermission("deploy.manage");
    const parsed = serviceMaintenanceSchema.safeParse(input);
    if (!parsed.success) return { error: await firstIssue(parsed.error, "maintenance.invalid") };
    const { enabled, until } = parsed.data;
    if (enabled && until !== null && Date.parse(until) <= Date.now())
        return { error: await reply("maintenance.past") };
    try {
        const access = await requireApplicationAccess(applicationId, user.id, "domains.manage");
        const result = await maintenance.saveMaintenance(applicationId, parsed.data);
        await recordDeployAudit({
            actorId: user.id,
            orgId: access.orgId ?? undefined,
            action: enabled ? "deploy.maintenance.on" : "deploy.maintenance.off",
            targetType: "application",
            targetId: applicationId,
            metadata: { until, allowed: parsed.data.allow.length }
        });
        revalidatePath(DEPLOY_PATH);
        return result;
    } catch (caught) {
        return { error: await failure(caught, "maintenance.saveFailed") };
    }
}

export async function saveDownPageAction(
    applicationId: string,
    input: unknown
): Promise<{ error?: string }> {
    const user = await requirePermission("deploy.manage");
    const parsed = servicePageSchema.safeParse(input);
    if (!parsed.success) return { error: await firstIssue(parsed.error, "maintenance.invalid") };
    try {
        const access = await requireApplicationAccess(applicationId, user.id, "domains.manage");
        await maintenance.saveDownPage(applicationId, parsed.data);
        await recordDeployAudit({
            actorId: user.id,
            orgId: access.orgId ?? undefined,
            action: "deploy.downpage.set",
            targetType: "application",
            targetId: applicationId,
            metadata: { own: Boolean(parsed.data.title || parsed.data.message) }
        });
        return {};
    } catch (caught) {
        return { error: await failure(caught, "maintenance.saveFailed") };
    }
}
