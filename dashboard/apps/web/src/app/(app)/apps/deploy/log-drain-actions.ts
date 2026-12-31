"use server";

/**
 * Where a project's logs are also sent. Whoever sets it up hands every line of
 * the project to somebody else, so it takes both changing the project's settings
 * and reading its logs, in all of its environments.
 */

import { z } from "zod";
import { reply } from "./reply";
import * as core from "@polaris/core";
import * as drains from "@/lib/deploy/log-drains";
import type { NamespaceKey } from "@/lib/i18n/types";
import { recordDeployAudit } from "@/lib/deploy-audit";
import { requirePermission, userHasManage } from "@/lib/session";
import { accessCan, requireProjectAccess, type ProjectAccess } from "@/lib/deploy-project-access";

const ERROR_KEYS = {
    notFound: "logDrains.notFound",
    limit: "logDrains.limit",
    token: "logDrains.token",
    environment: "logDrains.environment"
} as const satisfies Record<drains.LogDrainErrorCode, NamespaceKey<"deployServer">>;

async function failure(caught: unknown, fallback: NamespaceKey<"deployServer">) {
    if (caught instanceof drains.LogDrainError)
        return { error: await reply(ERROR_KEYS[caught.code], { limit: core.MAX_LOG_DRAINS }) };
    console.error("polaris: a log forwarding action failed:", caught);
    return { error: await reply(fallback) };
}

/** Whether this access covers what a project's logs are, every environment of it. */
function covers(access: ProjectAccess): boolean {
    return (
        accessCan(access, "project.settings") &&
        accessCan(access, "logs.read") &&
        access.environmentIds === null
    );
}

async function editorAccess(projectId: string, userId: string): Promise<ProjectAccess> {
    const access = await requireProjectAccess(projectId, userId, "project.settings");
    if (!covers(access)) throw new drains.LogDrainError("notFound");
    return access;
}

function audit(access: ProjectAccess, actorId: string, action: string, id: string) {
    return recordDeployAudit({
        actorId,
        action,
        orgId: access.orgId ?? undefined,
        targetType: "project",
        targetId: access.projectId,
        metadata: { logDrainId: id }
    });
}

export async function listLogDrainsAction(projectId: string): Promise<{
    error?: string;
    data?: { drains: drains.LogDrainView[]; canEdit: boolean };
}> {
    const user = await requirePermission("deploy.read");
    try {
        const id = z.string().uuid().parse(projectId);
        const access = await requireProjectAccess(id, user.id, "project.read");
        // An address is the project's business with somebody else: shown to who may set it.
        const canEdit = covers(access) && (await userHasManage(user, "deploy.manage"));
        return { data: { drains: canEdit ? await drains.listLogDrains(id) : [], canEdit } };
    } catch (caught) {
        return failure(caught, "logDrains.loadFailed");
    }
}

export async function saveLogDrainAction(input: unknown): Promise<{
    error?: string;
    /** The place did not take the test line, and why. */
    failure?: drains.DrainFailure;
    drain?: drains.LogDrainView;
}> {
    const user = await requirePermission("deploy.manage");
    const parsed = core.logDrainInputSchema.safeParse(input);
    if (!parsed.success) return { error: await reply("logDrains.checkDetails") };
    try {
        const access = await editorAccess(parsed.data.projectId, user.id);
        const saved = await drains.saveLogDrain(parsed.data, { allowPrivate: user.isAdmin });
        if ("failure" in saved) return saved;
        await audit(
            access,
            user.id,
            parsed.data.id ? "deploy.logDrain.update" : "deploy.logDrain.create",
            saved.drain.id
        );
        return saved;
    } catch (caught) {
        return failure(caught, "logDrains.saveFailed");
    }
}

const targetSchema = z.object({ projectId: z.string().uuid(), id: z.string().uuid() });

export async function setLogDrainEnabledAction(input: unknown): Promise<{ error?: string }> {
    const user = await requirePermission("deploy.manage");
    const parsed = targetSchema.extend({ enabled: z.boolean() }).safeParse(input);
    if (!parsed.success) return { error: await reply("logDrains.checkDetails") };
    const { projectId, id, enabled } = parsed.data;
    try {
        const access = await editorAccess(projectId, user.id);
        await drains.setLogDrainEnabled(projectId, id, enabled);
        await audit(
            access,
            user.id,
            enabled ? "deploy.logDrain.enable" : "deploy.logDrain.disable",
            id
        );
        return {};
    } catch (caught) {
        return failure(caught, "logDrains.saveFailed");
    }
}

export async function deleteLogDrainAction(input: unknown): Promise<{ error?: string }> {
    const user = await requirePermission("deploy.manage");
    const parsed = targetSchema.safeParse(input);
    if (!parsed.success) return { error: await reply("logDrains.checkDetails") };
    try {
        const access = await editorAccess(parsed.data.projectId, user.id);
        await drains.deleteLogDrain(parsed.data.projectId, parsed.data.id);
        await audit(access, user.id, "deploy.logDrain.delete", parsed.data.id);
        return {};
    } catch (caught) {
        return failure(caught, "logDrains.removeFailed");
    }
}
