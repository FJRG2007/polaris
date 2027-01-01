"use server";

/** The sets of services people saved to create again (lib/deploy/own-templates). */

import { z } from "zod";
import { requirePermission } from "@/lib/session";
import { failure, firstIssue, reply } from "./reply";
import { recordDeployAudit } from "@/lib/deploy-audit";
import * as templates from "@/lib/deploy/own-templates";
import { requireEnvironmentAccess } from "@/lib/deploy-project-access";
import { stackSourceSchema, type StackSource } from "@/lib/deploy/stack-source";

const environmentId = z.string().uuid();
const oneSchema = z.object({ environmentId, id: z.string().uuid() });
const saveSchema = z.object({
    environmentId,
    name: z.string().trim().min(1, "ownTemplates.nameRequired").max(80, "ownTemplates.nameLong"),
    description: z.string().trim().max(300, "ownTemplates.descriptionLong").default(""),
    source: stackSourceSchema
});

/** Whoever can add services there, on the shelf that project stands on. */
async function shelfOf(id: string) {
    const user = await requirePermission("deploy.manage");
    return { user, access: await requireEnvironmentAccess(id, user.id, "service.create") };
}

async function problemOf(caught: unknown): Promise<string> {
    if (caught instanceof templates.OwnTemplateError)
        return reply(`ownTemplates.${caught.reason}`, { max: templates.OWN_TEMPLATES_MOST });
    return failure(caught, "ownTemplates.failed");
}

export async function listOwnTemplatesAction(
    value: unknown
): Promise<{ error?: string; templates?: templates.OwnTemplate[] }> {
    const parsed = z.object({ environmentId }).safeParse(value);
    if (!parsed.success) return { error: await reply("ownTemplates.failed") };
    try {
        const { user, access } = await shelfOf(parsed.data.environmentId);
        return { templates: await templates.listOwnTemplates(access, user.id) };
    } catch (caught) {
        return { error: await problemOf(caught) };
    }
}

export async function openOwnTemplateAction(
    value: unknown
): Promise<{ error?: string; source?: StackSource }> {
    const parsed = oneSchema.safeParse(value);
    if (!parsed.success) return { error: await reply("ownTemplates.missing") };
    try {
        const { access } = await shelfOf(parsed.data.environmentId);
        return { source: await templates.ownTemplateSource(access, parsed.data.id) };
    } catch (caught) {
        return { error: await problemOf(caught) };
    }
}

export async function saveOwnTemplateAction(value: unknown): Promise<{ error?: string }> {
    const parsed = saveSchema.safeParse(value);
    if (!parsed.success) return { error: await firstIssue(parsed.error, "ownTemplates.failed") };
    const { environmentId: at, ...input } = parsed.data;
    try {
        const { user, access } = await shelfOf(at);
        const { id, replaced } = await templates.saveOwnTemplate(access, user.id, input);
        await recordDeployAudit({
            actorId: user.id,
            orgId: access.orgId ?? undefined,
            action: replaced ? "deploy.template.update" : "deploy.template.create",
            targetType: "deploy-template",
            targetId: id
        });
        return {};
    } catch (caught) {
        return { error: await problemOf(caught) };
    }
}

export async function deleteOwnTemplateAction(value: unknown): Promise<{ error?: string }> {
    const parsed = oneSchema.safeParse(value);
    if (!parsed.success) return { error: await reply("ownTemplates.missing") };
    try {
        const { user, access } = await shelfOf(parsed.data.environmentId);
        await templates.deleteOwnTemplate(access, user.id, parsed.data.id);
        await recordDeployAudit({
            actorId: user.id,
            orgId: access.orgId ?? undefined,
            action: "deploy.template.delete",
            targetType: "deploy-template",
            targetId: parsed.data.id
        });
        return {};
    } catch (caught) {
        return { error: await problemOf(caught) };
    }
}
