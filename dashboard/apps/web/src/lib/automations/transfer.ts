/**
 * Export, preview and import of automations in their portable form.
 *
 * An import creates drafts only: switched off, unpublished, with no local
 * network access. Publishing is where secrets, webhooks and destinations are
 * checked against whoever publishes.
 */

import { madeBy } from "./quota";
import { withRoom } from "@/lib/limits/room";
import { prisma } from "@polaris/db";
import * as core from "@polaris/core";
import type { RunActor } from "./types";
import { listSecrets } from "./secrets";
import { randomUUID } from "node:crypto";
import { automationIssues } from "./node-registry";
import { createFolder, listFolders } from "./organize";
import { mayEditShelf, mayReadShelf, type Shelf } from "./runner";
import { AutomationAccessError, load, shelfWhere } from "./service";

const L = core.AUTOMATION_LIMITS;

export async function exportAutomations(
    actor: RunActor,
    ids: readonly string[]
): Promise<core.AutomationFile> {
    const unique = [...new Set(ids)].slice(0, core.TRANSFER_LIMITS.automations);
    const automations: core.TransferAutomation[] = [];
    for (const id of unique) {
        const row = await load(actor, id, false);
        // Somebody it was only shared with is not told what the secrets are called.
        const secrets = (await mayReadShelf(actor, row)) ? await listSecrets(row) : [];
        const filed = await prisma.automation.findUnique({
            where: { id },
            select: { folderId: true, tags: true }
        });
        const folder = filed?.folderId
            ? await prisma.automationFolder.findUnique({
                  where: { id: filed.folderId },
                  select: { name: true }
              })
            : null;
        const graph = core.automationGraphSchema.safeParse(row.draft);
        if (!graph.success) throw new AutomationAccessError("invalid");
        const stripped = core.stripForExport(
            graph.data,
            new Map(secrets.map((secret) => [secret.id, secret])),
            randomUUID
        );
        automations.push({
            key: id,
            name: row.name,
            description: row.description,
            mode: row.mode as core.AutomationMode,
            maxRuns: row.maxRuns,
            rateLimit: row.rateLimit,
            tags: filed?.tags ?? [],
            folder: folder?.name ?? null,
            graph: stripped.graph,
            secrets: stripped.secrets
        });
    }
    if (automations.length === 0) throw new AutomationAccessError("notFound");
    return {
        format: core.AUTOMATION_FILE_FORMAT,
        version: core.AUTOMATION_FILE_VERSION,
        exportedAt: new Date().toISOString(),
        automations
    };
}

export interface ImportItem {
    readonly name: string;
    /** False when the automation cannot be read at all, with where it went wrong. */
    readonly readable: boolean;
    readonly where?: string;
    /** Step types this server has no app for. They are kept, and block publishing. */
    readonly unknown: readonly string[];
    /** Things to fix before it can be published. */
    readonly problems: number;
    readonly secrets: core.TransferAutomation["secrets"];
}

export interface ImportPreview {
    readonly items: readonly ImportItem[];
    /** The shelf's secrets, to pick from. */
    readonly secrets: readonly { id: string; name: string; kind: string }[];
}

export function unknownSteps(graph: core.AutomationGraph): string[] {
    const unknown = graph.nodes
        .map((node) => node.type)
        .filter(
            (type) => !core.isCoreNodeType(type) && !core.appNode(type) && !core.appStep(type)
        );
    return [...new Set(unknown)];
}

async function writable(actor: RunActor, shelf: Shelf): Promise<void> {
    if (actor.scoped || !(await mayEditShelf(actor, shelf)))
        throw new AutomationAccessError("forbidden");
}

export async function previewImport(
    actor: RunActor,
    shelf: Shelf,
    file: core.AutomationFile
): Promise<ImportPreview> {
    await writable(actor, shelf);
    const items: ImportItem[] = [];
    for (const entry of file.automations) {
        const graph = core.automationGraphSchema.safeParse(entry.graph);
        if (!graph.success) {
            items.push({
                name: entry.name,
                readable: false,
                where: graph.error.issues[0]?.path.join("."),
                unknown: [],
                problems: 0,
                secrets: []
            });
            continue;
        }
        const issues = core.blockingIssues(await automationIssues(graph.data));
        items.push({
            name: entry.name,
            readable: true,
            unknown: unknownSteps(graph.data),
            problems: issues.length,
            secrets: entry.secrets
        });
    }
    const secrets = await listSecrets(shelf);
    return { items, secrets: secrets.map(({ id, name, kind }) => ({ id, name, kind })) };
}

export interface Imported {
    readonly created: readonly string[];
    /** Names of the ones that could not be read, so nothing is lost without a word. */
    readonly skipped: readonly string[];
}

export async function importAutomations(
    actor: RunActor,
    shelf: Shelf,
    file: core.AutomationFile,
    choices: Readonly<Record<string, string>>
): Promise<Imported> {
    await writable(actor, shelf);
    const readable: { entry: core.TransferAutomation; graph: core.AutomationGraph }[] = [];
    const skipped: string[] = [];
    for (const entry of file.automations) {
        const graph = core.automationGraphSchema.safeParse(entry.graph);
        if (graph.success) readable.push({ entry, graph: graph.data });
        else skipped.push(entry.name);
    }
    const held = await prisma.automation.count({ where: shelfWhere(shelf) });
    if (held + readable.length > L.perShelf) throw new AutomationAccessError("limit");
    // Only a secret of this shelf may be put into a step.
    const own = new Set((await listSecrets(shelf)).map((secret) => secret.id));
    if (Object.values(choices).some((id) => !own.has(id)))
        throw new AutomationAccessError("secretMissing");
    const chosen = new Map(Object.entries(choices));

    const folders = new Map(
        (await listFolders(actor, shelf)).map((folder) => [folder.name.toLowerCase(), folder.id])
    );
    const folderId = async (name: string | null): Promise<string | null> => {
        if (!name) return null;
        const known = folders.get(name.toLowerCase());
        if (known) return known;
        const parsed = core.automationFolderNameSchema.safeParse(name);
        if (!parsed.success || folders.size >= core.AUTOMATION_ORGANIZE_LIMITS.foldersPerShelf)
            return null;
        const made = await createFolder(actor, shelf, parsed.data);
        folders.set(made.name.toLowerCase(), made.id);
        return made.id;
    };

    const ids = new Map<string, string>();
    const written: { id: string; graph: core.AutomationGraph }[] = [];
    for (const { entry, graph } of readable) {
        const filled = core.withoutPins(core.fillSecrets(graph, chosen));
        const folder = await folderId(entry.folder);
        const row = await withRoom(actor.id, [madeBy(actor.id)], (db) => db.automation.create({
            data: {
                orgId: shelf.orgId,
                userId: shelf.userId,
                createdById: actor.id,
                name: entry.name,
                description: entry.description,
                folderId: folder,
                tags: [...new Set(entry.tags)],
                draft: filled as object,
                mode: entry.mode,
                maxRuns: entry.maxRuns,
                rateLimit: entry.rateLimit
            },
            select: { id: true }
        }));
        if (entry.key) ids.set(entry.key, row.id);
        written.push({ id: row.id, graph: filled });
    }
    // A step that called another automation of the same file calls its copy.
    for (const { id, graph } of written) {
        const remapped = core.remapAutomationRefs(graph, ids);
        if (JSON.stringify(remapped) === JSON.stringify(graph)) continue;
        await prisma.automation.update({ where: { id }, data: { draft: remapped as object } });
    }
    return { created: written.map((row) => row.id), skipped };
}
