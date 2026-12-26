/**
 * Automations kept as templates: yours, your organization's, or reachable by
 * anyone holding a link. What is stored is the export file, so a template never
 * holds a secret, and installing one is an import.
 */

import { prisma } from "@polaris/db";
import * as core from "@polaris/core";
import type { RunActor } from "./types";
import { randomBytes } from "node:crypto";
import { exportAutomations } from "./transfer";
import { AutomationAccessError } from "./service";
import { mayEditShelf, mayReadShelf, type Shelf } from "./runner";

export const TEMPLATES_PER_OWNER = 100;

export interface TemplateRow {
    readonly id: string;
    readonly name: string;
    readonly description: string;
    readonly visibility: core.TemplateVisibility;
    /** Where its file is served, for one shared by link; only for who may change it. */
    readonly linkPath: string | null;
    readonly mine: boolean;
    readonly mayDelete: boolean;
}

export function templateLinkPath(token: string): string {
    return `${core.TEMPLATE_LINK_PREFIX}${token}`;
}

export async function saveTemplate(
    actor: RunActor,
    shelf: Shelf,
    input: core.SaveTemplate
): Promise<{ id: string; linkPath: string | null }> {
    // An organization's template is something its editors publish to the others.
    if (actor.scoped) throw new AutomationAccessError("forbidden");
    if (input.visibility === "org" && !shelf.orgId) throw new AutomationAccessError("invalid");
    if (shelf.orgId && !(await mayEditShelf(actor, shelf)))
        throw new AutomationAccessError("forbidden");
    if (
        (await prisma.automationSavedTemplate.count({ where: { ownerId: actor.id } })) >=
        TEMPLATES_PER_OWNER
    )
        throw new AutomationAccessError("limit");
    const file = await exportAutomations(actor, input.ids);
    const token = input.visibility === "link" ? randomBytes(24).toString("base64url") : null;
    const row = await prisma.automationSavedTemplate.create({
        data: {
            ownerId: actor.id,
            orgId: shelf.orgId,
            visibility: input.visibility,
            name: input.name,
            description: input.description,
            document: file as object,
            linkToken: token
        },
        select: { id: true }
    });
    return { id: row.id, linkPath: token ? templateLinkPath(token) : null };
}

/** Which templates this reader sees from this shelf. */
async function visible(actor: RunActor, shelf: Shelf) {
    const shared =
        shelf.orgId && (await mayReadShelf(actor, shelf))
            ? [{ orgId: shelf.orgId, visibility: { in: ["org", "link"] } }]
            : [];
    return { OR: [{ ownerId: actor.id }, ...shared] };
}

export async function listTemplates(actor: RunActor, shelf: Shelf): Promise<TemplateRow[]> {
    if (actor.scoped) return [];
    const rows = await prisma.automationSavedTemplate.findMany({
        where: await visible(actor, shelf),
        orderBy: { updatedAt: "desc" },
        take: TEMPLATES_PER_OWNER,
        select: {
            id: true,
            name: true,
            description: true,
            visibility: true,
            linkToken: true,
            ownerId: true,
            orgId: true
        }
    });
    const editsOrg = shelf.orgId ? await mayEditShelf(actor, shelf) : false;
    return rows.map((row) => {
        const mine = row.ownerId === actor.id;
        const mayDelete = mine || (editsOrg && row.orgId === shelf.orgId);
        return {
            id: row.id,
            name: row.name,
            description: row.description,
            visibility: row.visibility as core.TemplateVisibility,
            linkPath: mayDelete && row.linkToken ? templateLinkPath(row.linkToken) : null,
            mine,
            mayDelete
        };
    });
}

export async function templateFile(actor: RunActor, shelf: Shelf, id: string): Promise<string> {
    const row = await prisma.automationSavedTemplate.findFirst({
        where: { AND: [{ id }, await visible(actor, shelf)] },
        select: { document: true }
    });
    if (!row || actor.scoped) throw new AutomationAccessError("notFound");
    return JSON.stringify(row.document, null, 2);
}

export async function deleteTemplate(actor: RunActor, shelf: Shelf, id: string): Promise<void> {
    const found = (await listTemplates(actor, shelf)).find((row) => row.id === id);
    if (!found) throw new AutomationAccessError("notFound");
    if (!found.mayDelete) throw new AutomationAccessError("forbidden");
    await prisma.automationSavedTemplate.delete({ where: { id } });
}

/** The file behind a shared link, or null. The token is the whole permission. */
export async function templateByToken(token: string): Promise<unknown> {
    if (!/^[\w-]{32}$/.test(token)) return null;
    const row = await prisma.automationSavedTemplate.findUnique({
        where: { linkToken: token },
        select: { document: true, visibility: true }
    });
    return row?.visibility === "link" ? row.document : null;
}
