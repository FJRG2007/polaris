"use server";

/**
 * Connecting a variable group to the secret manager its values are kept in. Reading
 * where it is needs what reading the group does; anything else, the right to change it.
 * The secret that opens it is written here and never read back.
 */

import { z } from "zod";
import { reply } from "./reply";
import { revalidatePath } from "next/cache";
import { requirePermission } from "@/lib/session";
import { recordDeployAudit } from "@/lib/deploy-audit";
import * as groups from "@/lib/deploy/variable-groups";
import * as sources from "@/lib/deploy/secret-sources/service";
import * as form from "@/lib/deploy/secret-sources/form";

type Answer = { source?: form.SecretSourceView | null; error?: string };
const groupId = z.string().uuid();

async function changing(id: unknown) {
    const user = await requirePermission("deploy.manage");
    const parsed = groupId.safeParse(id);
    if (!parsed.success) throw new groups.VariableGroupError("notFound");
    return { user, group: await groups.requireGroup(user, parsed.data, "edit") };
}

async function failure(caught: unknown): Promise<{ error: string }> {
    if (caught instanceof groups.VariableGroupError)
        return { error: await reply(`variableGroups.${caught.code}`) };
    console.error("[secret-sources]", caught instanceof Error ? caught.message : caught);
    return { error: await reply("secretSources.failed") };
}

const audit = (
    { user, group }: Awaited<ReturnType<typeof changing>>,
    action: string,
    metadata: Record<string, unknown> = {}
) =>
    recordDeployAudit({
        actorId: user.id,
        orgId: group.orgId ?? undefined,
        action,
        targetType: "variable-group",
        targetId: group.id,
        metadata
    });

export async function secretSourceAction(id: string): Promise<Answer> {
    const user = await requirePermission("deploy.read");
    const parsed = groupId.safeParse(id);
    if (!parsed.success) return { error: await reply("variableGroups.notFound") };
    try {
        await groups.requireGroup(user, parsed.data, "read");
        return { source: await sources.sourceOf(parsed.data, user.id) };
    } catch (caught) {
        return failure(caught);
    }
}

export async function connectSecretSourceAction(input: unknown): Promise<Answer> {
    const parsed = form.sourceInputSchema.safeParse(input);
    if (!parsed.success) return { error: await reply("secretSources.invalid") };
    const { kind, values, redeploy } = parsed.data;
    try {
        const held = await changing(parsed.data.groupId);
        if (Object.keys(form.sourceIssues(kind, values, true)).length > 0)
            return { error: await reply("secretSources.invalid") };
        const answer = await sources.connectSource({
            groupId: held.group.id,
            kind,
            values,
            redeploy,
            userId: held.user.id
        });
        if ("problem" in answer) return { error: await reply(`secretSources.${answer.problem}`) };
        await audit(held, "deploy.secret-source.connect", { kind });
        revalidatePath("/apps/deploy");
        return { source: answer.source };
    } catch (caught) {
        return failure(caught);
    }
}

export async function syncSecretSourceAction(id: string): Promise<Answer> {
    try {
        const held = await changing(id);
        return { source: await sources.syncSource(held.group.id, held.user.id) };
    } catch (caught) {
        return failure(caught);
    }
}

export async function disconnectSecretSourceAction(id: string): Promise<Answer> {
    try {
        const held = await changing(id);
        if (await sources.disconnectSource(held.group.id)) await audit(held, "deploy.secret-source.disconnect");
        return { source: null };
    } catch (caught) {
        return failure(caught);
    }
}
