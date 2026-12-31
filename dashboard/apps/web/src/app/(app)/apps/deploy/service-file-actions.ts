"use server";

/**
 * The files a service finds inside its container: list, open, save and remove.
 *
 * Held to the same rights as its variables, which they are stored beside.
 * Opening a secret one is written to the audit, as revealing a variable is; the
 * contents never are. Nothing here redeploys: the panel offers that on its own,
 * to somebody who may deploy.
 */

import { reply } from "./reply";
import { revalidatePath } from "next/cache";
import { requirePermission } from "@/lib/session";
import * as files from "@/lib/deploy/service-files";
import { recordDeployAudit } from "@/lib/deploy-audit";
import { requireVariableScopeAccess } from "@/lib/deploy/variable-groups";
import {
    saveServiceFileSchema,
    serviceFileRefSchema,
    type ServiceFileView
} from "@/lib/deploy/service-files-schema";

const DEPLOY_PATH = "/apps/deploy";

async function failure(caught: unknown): Promise<{ error: string }> {
    if (caught instanceof files.ServiceFileError)
        return { error: await reply(`files.${caught.code}`) };
    console.error("polaris: a service file action failed:", caught);
    return { error: await reply("files.failed") };
}

async function audit(
    user: { id: string },
    orgId: string | null,
    applicationId: string,
    action: string,
    metadata: Record<string, unknown>
): Promise<void> {
    await recordDeployAudit({
        actorId: user.id,
        orgId: orgId ?? undefined,
        action,
        targetType: "application",
        targetId: applicationId,
        metadata
    });
}

export async function serviceFilesAction(
    applicationId: string
): Promise<{ error?: string; files?: ServiceFileView[] }> {
    const user = await requirePermission("deploy.read");
    const id = serviceFileRefSchema.shape.applicationId.safeParse(applicationId);
    if (!id.success) return { error: await reply("files.failed") };
    try {
        await requireVariableScopeAccess("application", id.data, user, "variables.read");
        return { files: await files.listServiceFiles(id.data) };
    } catch (caught) {
        return failure(caught);
    }
}

export async function readServiceFileAction(
    input: unknown
): Promise<{ error?: string; content?: string }> {
    const user = await requirePermission("deploy.read");
    const parsed = serviceFileRefSchema.safeParse(input);
    if (!parsed.success) return { error: await reply("files.gone") };
    const { applicationId, fileId } = parsed.data;
    try {
        const access = await requireVariableScopeAccess(
            "application",
            applicationId,
            user,
            "variables.read",
            { reveal: true }
        );
        const file = await files.readServiceFile(applicationId, fileId);
        if (file.isSecret)
            await audit(user, access.orgId, applicationId, "deploy.file.reveal", {
                path: file.path
            });
        return { content: file.content };
    } catch (caught) {
        return failure(caught);
    }
}

export async function saveServiceFileAction(input: unknown): Promise<{ error?: string }> {
    const user = await requirePermission("deploy.manage");
    const parsed = saveServiceFileSchema.safeParse(input);
    if (!parsed.success) return { error: await reply("files.invalid") };
    const { applicationId, path, isSecret } = parsed.data;
    try {
        const access = await requireVariableScopeAccess(
            "application",
            applicationId,
            user,
            "variables.write"
        );
        await files.saveServiceFile(parsed.data);
        await audit(user, access.orgId, applicationId, "deploy.file.set", {
            path,
            secret: isSecret
        });
        revalidatePath(DEPLOY_PATH);
        return {};
    } catch (caught) {
        return failure(caught);
    }
}

export async function deleteServiceFileAction(input: unknown): Promise<{ error?: string }> {
    const user = await requirePermission("deploy.manage");
    const parsed = serviceFileRefSchema.safeParse(input);
    if (!parsed.success) return { error: await reply("files.gone") };
    const { applicationId, fileId } = parsed.data;
    try {
        const access = await requireVariableScopeAccess(
            "application",
            applicationId,
            user,
            "variables.write"
        );
        const path = await files.deleteServiceFile(applicationId, fileId);
        await audit(user, access.orgId, applicationId, "deploy.file.remove", { path });
        revalidatePath(DEPLOY_PATH);
        return {};
    } catch (caught) {
        return failure(caught);
    }
}
