"use server";

/**
 * A service's password. Who reaches the service is managed with its domains, so
 * saving it asks for the same, and it is audited without ever naming the password.
 */

import { z } from "zod";
import { failure, reply } from "./reply";
import { revalidatePath } from "next/cache";
import { requirePermission } from "@/lib/session";
import { recordDeployAudit } from "@/lib/deploy-audit";
import {
    PASSWORD_LINK_HOURS,
    servicePasswordInputSchema,
    serviceReserveInputSchema
} from "@polaris/core";
import * as passwords from "@/lib/deploy/service-password";
import { requireApplicationAccess } from "@/lib/deploy-project-access";

const linkSchema = z
    .object({
        addressId: z.string().uuid(),
        hours: z.number().refine((hours) => PASSWORD_LINK_HOURS.some((one) => one === hours))
    })
    .strict();

/** A link that opens one address without the password for a while. */
export async function servicePasswordLinkAction(
    applicationId: string,
    input: unknown
): Promise<{ error: string } | { error?: undefined; url: string; until: number }> {
    const user = await requirePermission("deploy.manage");
    const parsed = linkSchema.safeParse(input);
    if (!parsed.success) return { error: await reply("password.invalid") };
    try {
        const access = await requireApplicationAccess(applicationId, user.id, "domains.manage");
        const { addressId, hours } = parsed.data;
        const until = Date.now() + hours * 60 * 60_000;
        const url = await passwords.servicePasswordLink(applicationId, addressId, until);
        if (!url) return { error: await reply("password.invalid") };
        await recordDeployAudit({
            actorId: user.id,
            orgId: access.orgId ?? undefined,
            action: "deploy.password.link",
            targetType: "application",
            targetId: applicationId,
            metadata: { address: new URL(url).host, hours }
        });
        return { url, until };
    } catch (caught) {
        return { error: await failure(caught, "password.linkFailed") };
    }
}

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

/** The password asked while nobody can sign in to Polaris; null takes it off. */
export async function saveServiceReserveAction(
    applicationId: string,
    input: unknown
): Promise<{ error?: string }> {
    const user = await requirePermission("deploy.manage");
    const parsed = serviceReserveInputSchema.safeParse(input);
    if (!parsed.success) return { error: await reply("password.invalid") };
    try {
        const access = await requireApplicationAccess(applicationId, user.id, "domains.manage");
        await passwords.saveServiceReserve(applicationId, parsed.data);
        await recordDeployAudit({
            actorId: user.id,
            orgId: access.orgId ?? undefined,
            action: parsed.data === null ? "deploy.reserve.off" : "deploy.reserve.set",
            targetType: "application",
            targetId: applicationId,
            metadata: {}
        });
        revalidatePath("/apps/deploy");
        return {};
    } catch (caught) {
        return { error: await failure(caught, "password.saveFailed") };
    }
}
