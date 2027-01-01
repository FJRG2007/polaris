"use server";

/**
 * The most CPU and memory a service's builds may take. Reading asks for seeing the
 * project; changing them, for `service.configure`. The next build takes them.
 */

import { reply } from "./reply";
import { revalidatePath } from "next/cache";
import { requirePermission } from "@/lib/session";
import { recordDeployAudit } from "@/lib/deploy-audit";
import { requireApplicationAccess } from "@/lib/deploy-project-access";
import { readBuildLimits, setBuildLimits } from "@/lib/deploy/build-limits";
import { resourceLimitsSchema, type ResourceLimitsInput } from "@polaris/core";

export async function buildLimitsAction(
    applicationId: string
): Promise<{ error?: string; limits?: ResourceLimitsInput }> {
    const user = await requirePermission("deploy.read");
    try {
        const access = await requireApplicationAccess(applicationId, user.id, "project.read");
        return { limits: await readBuildLimits(applicationId, access.ownerId) };
    } catch (caught) {
        console.error("polaris: reading build limits failed:", caught);
        return { error: await reply("behaviour.loadFailed") };
    }
}

export async function setBuildLimitsAction(
    applicationId: string,
    value: unknown
): Promise<{ error?: string }> {
    const user = await requirePermission("deploy.manage");
    const parsed = resourceLimitsSchema.safeParse(value);
    if (!parsed.success) return { error: await reply("behaviour.saveFailed") };
    try {
        const access = await requireApplicationAccess(applicationId, user.id, "service.configure");
        if (!(await setBuildLimits(applicationId, access.ownerId, parsed.data))) return {};
        await recordDeployAudit({
            actorId: user.id,
            action: "deploy.app.buildLimits",
            targetType: "application",
            targetId: applicationId,
            metadata: { cpus: parsed.data.cpus, memoryMb: parsed.data.memoryMb }
        });
        revalidatePath("/apps/deploy");
        return {};
    } catch (caught) {
        console.error("polaris: saving build limits failed:", caught);
        return { error: await reply("behaviour.saveFailed") };
    }
}
