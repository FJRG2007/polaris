"use server";

/** What a release changed since it went live. Asked for with the same access as its logs. */

import { z } from "zod";
import { requirePermission } from "@/lib/session";
import { requireDeploymentAccess } from "@/lib/deploy-project-access";
import { deployImpact, type DeployImpact } from "@/lib/deploy/impact-service";

const deploymentSchema = z.string().uuid();

export async function deployImpactAction(deploymentId: string): Promise<{ impact: DeployImpact | null }> {
    const parsed = deploymentSchema.safeParse(deploymentId);
    if (!parsed.success) return { impact: null };
    const user = await requirePermission("deploy.read");
    const access = await requireDeploymentAccess(parsed.data, user.id, "logs.read").catch(() => null);
    return { impact: access ? await deployImpact(parsed.data, access.ownerId) : null };
}
