"use server";

/**
 * A service's password. Who reaches the service is managed with its domains, so
 * saving it asks for the same, and it is audited without ever naming the password.
 */

import { failure, reply } from "./reply";
import { revalidatePath } from "next/cache";
import { requirePermission } from "@/lib/session";
import { recordDeployAudit } from "@/lib/deploy-audit";
import { servicePasswordInputSchema } from "@polaris/core";
import * as passwords from "@/lib/deploy/service-password";
import { requireApplicationAccess } from "@/lib/deploy-project-access";

export async function servicePasswordAction(
    applicationId: string
): Promise<{ error: string } | passwords.ServicePasswordView> {
    const user = await requirePermission("deploy.read");
    try {
        await requireApplicationAccess(applicationId, user.id, "project.read");
        return await passwords.readServicePassword(applicationId);
    } catch (caught) {
        return { error: await failure(caught, "password.loadFailed") };
    }
}

export async function saveServicePasswordAction(
    applicationId: string,
    input: unknown
): Promise<{ error?: string }> {
    const user = await requirePermission("deploy.manage");
    const parsed = servicePasswordInputSchema.nullable().safeParse(input);
    if (!parsed.success) return { error: await reply("password.invalid") };
    try {
        const access = await requireApplicationAccess(applicationId, user.id, "domains.manage");
        if (!(await passwords.saveServicePassword(applicationId, parsed.data)))
            return { error: await reply("password.invalid") };
        await recordDeployAudit({
            actorId: user.id,
            orgId: access.orgId ?? undefined,
            action: parsed.data ? "deploy.password.set" : "deploy.password.off",
            targetType: "application",
            targetId: applicationId,
            metadata: parsed.data
                ? {
                      scope: parsed.data.scope,
                      changed: parsed.data.password !== undefined,
                      open: parsed.data.open.length
                  }
                : {}
        });
        revalidatePath("/apps/deploy");
        return {};
    } catch (caught) {
        return { error: await failure(caught, "password.saveFailed") };
    }
}
