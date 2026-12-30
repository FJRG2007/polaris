"use server";

/**
 * The feature flags of a project's apps. Reading them takes the project;
 * changing one, or seeing the keys apps ask with, takes changing the project's
 * settings in all of its environments, since a flag reaches every one of them.
 */

import { z } from "zod";
import { reply } from "./reply";
import { prisma } from "@polaris/db";
import * as core from "@polaris/core";
import * as flags from "@/lib/deploy/app-flags";
import { appBaseUrl } from "@/lib/domain-service";
import * as serve from "@/lib/deploy/app-flag-serve";
import type { NamespaceKey } from "@/lib/i18n/types";
import { recordDeployAudit } from "@/lib/deploy-audit";
import { requirePermission, userHasManage } from "@/lib/session";
import { evaluateFlag, type FlagAnswer } from "@/lib/deploy/app-flag-evaluate";
import { accessCan, requireProjectAccess, type ProjectAccess } from "@/lib/deploy-project-access";

const ERROR_KEYS = {
    notFound: "appFlags.notFound",
    limit: "appFlags.limit",
    taken: "appFlags.taken",
    changed: "appFlags.changed"
} as const satisfies Record<flags.AppFlagErrorCode, NamespaceKey<"deployServer">>;

async function failure(caught: unknown, fallback: NamespaceKey<"deployServer">) {
    if (caught instanceof flags.AppFlagError)
        return { error: await reply(ERROR_KEYS[caught.code], { limit: core.MAX_APP_FLAGS }) };
    console.error("polaris: a feature flag action failed:", caught);
    return { error: await reply(fallback) };
}

const covers = (access: ProjectAccess) =>
    accessCan(access, "project.settings") && access.environmentIds === null;

async function editorAccess(projectId: string, userId: string): Promise<ProjectAccess> {
    const access = await requireProjectAccess(projectId, userId, "project.settings");
    if (!covers(access)) throw new flags.AppFlagError("notFound");
    return access;
}

function audit(
    access: ProjectAccess,
    actorId: string,
    action: string,
    metadata: Record<string, string>
) {
    return recordDeployAudit({
        actorId,
        action,
        orgId: access.orgId ?? undefined,
        targetType: "project",
        targetId: access.projectId,
        metadata
    });
}

export async function listAppFlagsAction(projectId: string): Promise<{
    error?: string;
    data?: { flags: flags.AppFlagView[]; canEdit: boolean };
}> {
    const user = await requirePermission("deploy.read");
    try {
        const id = z.string().uuid().parse(projectId);
        const access = await requireProjectAccess(id, user.id, "project.read");
        const canEdit = covers(access) && (await userHasManage(user, "deploy.manage"));
        // Somebody let into some environments only is not shown what the others do.
        const list = access.environmentIds === null ? await flags.listAppFlags(id) : [];
        return { data: { flags: list, canEdit } };
    } catch (caught) {
        return failure(caught, "appFlags.loadFailed");
    }
}

export async function saveAppFlagAction(
    input: unknown
): Promise<{ error?: string; flag?: flags.AppFlagView }> {
    const user = await requirePermission("deploy.manage");
    const parsed = core.appFlagInputSchema.safeParse(input);
    if (!parsed.success) return { error: await reply("appFlags.checkDetails") };
    try {
        const access = await editorAccess(parsed.data.projectId, user.id);
        const flag = await flags.saveAppFlag(parsed.data);
        const action = parsed.data.id ? "deploy.appFlag.update" : "deploy.appFlag.create";
        await audit(access, user.id, action, { flag: flag.key });
        return { flag };
    } catch (caught) {
        return failure(caught, "appFlags.saveFailed");
    }
}

const targetSchema = z.object({ projectId: z.string().uuid(), id: z.string().uuid() });

export async function switchAppFlagAction(
    input: unknown
): Promise<{ error?: string; flag?: flags.AppFlagView }> {
    const user = await requirePermission("deploy.manage");
    const parsed = targetSchema
        .extend({ environmentId: z.string().uuid().nullable(), enabled: z.boolean() })
        .safeParse(input);
    if (!parsed.success) return { error: await reply("appFlags.checkDetails") };
    const { projectId, id, environmentId, enabled } = parsed.data;
    try {
        const access = await editorAccess(projectId, user.id);
        const flag = await flags.switchAppFlag(projectId, id, environmentId, enabled);
        const action = enabled ? "deploy.appFlag.enable" : "deploy.appFlag.disable";
        await audit(access, user.id, action, {
            flag: flag.key,
            ...(environmentId ? { environmentId } : {})
        });
        return { flag };
    } catch (caught) {
        return failure(caught, "appFlags.saveFailed");
    }
}

export async function deleteAppFlagAction(input: unknown): Promise<{ error?: string }> {
    const user = await requirePermission("deploy.manage");
    const parsed = targetSchema.safeParse(input);
    if (!parsed.success) return { error: await reply("appFlags.checkDetails") };
    try {
        const access = await editorAccess(parsed.data.projectId, user.id);
        await flags.deleteAppFlag(parsed.data.projectId, parsed.data.id);
        await audit(access, user.id, "deploy.appFlag.delete", { flagId: parsed.data.id });
        return {};
    } catch (caught) {
        return failure(caught, "appFlags.removeFailed");
    }
}

const environmentSchema = z.object({
    projectId: z.string().uuid(),
    environmentId: z.string().uuid()
});

export interface FlagConnection {
    readonly endpoint: string;
    readonly serverKey: string;
    readonly clientKey: string;
}

async function connectionOf(
    projectId: string,
    environmentId: string
): Promise<FlagConnection> {
    const environment = await prisma.environment.findFirst({
        where: { id: environmentId, projectId },
        select: { flagKeyVersion: true }
    });
    if (!environment) throw new flags.AppFlagError("notFound");
    return {
        endpoint: serve.flagEndpoint(await appBaseUrl()),
        serverKey: serve.flagKeyOf("server", environmentId, environment.flagKeyVersion),
        clientKey: serve.flagKeyOf("client", environmentId, environment.flagKeyVersion)
    };
}

/** Where an environment's apps ask, and the keys they ask with. */
export async function appFlagConnectionAction(
    input: unknown
): Promise<{ error?: string; connection?: FlagConnection }> {
    const user = await requirePermission("deploy.manage");
    const parsed = environmentSchema.safeParse(input);
    if (!parsed.success) return { error: await reply("appFlags.checkDetails") };
    const { projectId, environmentId } = parsed.data;
    try {
        await editorAccess(projectId, user.id);
        return { connection: await connectionOf(projectId, environmentId) };
    } catch (caught) {
        return failure(caught, "appFlags.loadFailed");
    }
}

/** Replace an environment's keys. The old ones answer for a day more. */
export async function renewAppFlagKeysAction(
    input: unknown
): Promise<{ error?: string; connection?: FlagConnection }> {
    const user = await requirePermission("deploy.manage");
    const parsed = environmentSchema.safeParse(input);
    if (!parsed.success) return { error: await reply("appFlags.checkDetails") };
    const { projectId, environmentId } = parsed.data;
    try {
        const access = await editorAccess(projectId, user.id);
        await prisma.environment.updateMany({
            where: { id: environmentId, projectId },
            data: { flagKeyVersion: { increment: 1 }, flagKeyRotatedAt: new Date() }
        });
        const connection = await connectionOf(projectId, environmentId);
        await audit(access, user.id, "deploy.appFlag.renewKeys", { environmentId });
        return { connection };
    } catch (caught) {
        return failure(caught, "appFlags.saveFailed");
    }
}

/** What every flag of the project would answer somebody, without asking as them. */
export async function tryAppFlagsAction(input: unknown): Promise<{
    error?: string;
    answers?: { key: string; answer: FlagAnswer }[];
}> {
    const user = await requirePermission("deploy.read");
    const parsed = environmentSchema
        .extend({ context: core.flagContextSchema })
        .safeParse(input);
    if (!parsed.success) return { error: await reply("appFlags.checkDetails") };
    const { projectId, environmentId, context } = parsed.data;
    try {
        const access = await requireProjectAccess(projectId, user.id, "project.read");
        if (access.environmentIds !== null) throw new flags.AppFlagError("notFound");
        const rows = await prisma.appFlag.findMany({
            where: { projectId },
            orderBy: { key: "asc" },
            take: core.MAX_APP_FLAGS,
            select: { key: true, salt: true, definition: true }
        });
        const answers = rows.flatMap(({ key, salt, definition: text }) => {
            const definition = flags.definitionOf(text);
            if (!definition) return [];
            const state = core.flagStateIn(definition, environmentId);
            return [{ key, answer: evaluateFlag(definition, state, salt, context) }];
        });
        return { answers };
    } catch (caught) {
        return failure(caught, "appFlags.loadFailed");
    }
}
