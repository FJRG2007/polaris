"use server";

/**
 * Polar's Knowledge page: the collections, their sources, trying a search and
 * attaching collections. Each action checks the signed-in account and the
 * collection it names; somebody viewing as another account reads only.
 */

import { z } from "zod";
import { afterResponse } from "@/lib/after-response";
import { prisma } from "@polaris/db";
import { requireUser } from "@/lib/session";
import { polarAccessFor } from "@/lib/polar/access";
import { scopeOrgIdFor } from "@/lib/workspace-scope";
import * as shared from "@/lib/polar/knowledge/shared";
import * as service from "@/lib/polar/knowledge/service";

export type KnowledgeResult<T> = { ok: true; value: T } | { ok: false; error: string };

/** Run one call for the signed-in account; a refusal comes back as its code. */
async function run<T>(writes: boolean, work: (userId: string) => Promise<T>): Promise<KnowledgeResult<T>> {
    const user = await requireUser();
    if (!(await polarAccessFor(user.id)).use || (writes && user.viewingAs))
        return { ok: false, error: "not_allowed" };
    try {
        return { ok: true, value: await work(user.id) };
    } catch (error) {
        if (error instanceof service.KnowledgeRefusal) return { ok: false, error: error.code };
        console.error("polar knowledge: an action failed", error);
        return { ok: false, error: "failed" };
    }
}

const invalid = { ok: false, error: "invalid" } as const;

/** Read what was just added without waiting for the schedule. */
function readSoon(): void {
    afterResponse(async () => {
        const { runKnowledgePass } = await import("@/lib/polar/knowledge/ingest");
        await runKnowledgePass();
    });
}

export async function listKnowledgeAction() {
    return run(false, async (userId) => service.listKnowledge(userId, await scopeOrgIdFor(userId)));
}

export async function createKnowledgeAction(input: unknown) {
    const parsed = shared.createKnowledgeSchema.safeParse(input);
    if (!parsed.success) return invalid;
    return run(true, async (userId) => service.createKnowledge(userId, await scopeOrgIdFor(userId), parsed.data));
}

export async function knowledgeDetailAction(id: unknown) {
    const parsed = shared.knowledgeIdSchema.safeParse(id);
    if (!parsed.success) return invalid;
    return run(false, async (userId) => {
        const detail = await service.knowledgeDetail(userId, parsed.data);
        if (!detail) throw new service.KnowledgeRefusal("gone");
        return detail;
    });
}

export async function updateKnowledgeAction(input: unknown) {
    const parsed = shared.updateKnowledgeSchema.safeParse(input);
    if (!parsed.success) return invalid;
    return run(true, async (userId) => {
        await service.updateKnowledge(userId, parsed.data);
        readSoon();
        return true;
    });
}

export async function deleteKnowledgeAction(id: unknown) {
    const parsed = shared.knowledgeIdSchema.safeParse(id);
    if (!parsed.success) return invalid;
    return run(true, async (userId) => {
        await service.deleteKnowledge(userId, parsed.data);
        return true;
    });
}

const pageSchema = z.object({ id: shared.knowledgeIdSchema, cursor: z.string().uuid().optional() });

export async function listSourcesAction(input: unknown) {
    const parsed = pageSchema.safeParse(input);
    if (!parsed.success) return invalid;
    return run(false, (userId) => service.listSources(userId, parsed.data.id, parsed.data.cursor));
}

export async function addSourceAction(id: unknown, input: unknown) {
    const base = shared.knowledgeIdSchema.safeParse(id);
    const source = shared.addSourceSchema.safeParse(input);
    if (!base.success || !source.success) return invalid;
    return run(true, async (userId) => {
        const added = await service.addSource(userId, base.data, source.data);
        readSoon();
        return added;
    });
}

const sourceSchema = z.object({ id: shared.knowledgeIdSchema, sourceId: z.string().uuid() });

export async function removeSourceAction(input: unknown) {
    const parsed = sourceSchema.safeParse(input);
    if (!parsed.success) return invalid;
    return run(true, async (userId) => {
        await service.removeSource(userId, parsed.data.id, parsed.data.sourceId);
        return true;
    });
}

export async function refreshSourceAction(input: unknown) {
    const parsed = sourceSchema.safeParse(input);
    if (!parsed.success) return invalid;
    return run(true, async (userId) => {
        await service.refreshSource(userId, parsed.data.id, parsed.data.sourceId);
        readSoon();
        return true;
    });
}

const trySchema = z.object({ id: shared.knowledgeIdSchema, query: z.string().trim().min(1).max(400) });

export async function searchKnowledgeAction(input: unknown) {
    const parsed = trySchema.safeParse(input);
    if (!parsed.success) return invalid;
    return run(false, async (userId) => {
        const { searchKnowledge } = await import("@/lib/polar/knowledge/search");
        return searchKnowledge(userId, parsed.data.query, { bases: [parsed.data.id] });
    });
}

export async function passageAction(id: unknown) {
    const parsed = shared.knowledgeIdSchema.safeParse(id);
    if (!parsed.success) return invalid;
    return run(false, async (userId) => {
        const { readPassage } = await import("@/lib/polar/knowledge/search");
        const passage = await readPassage(userId, parsed.data);
        if (!passage) throw new service.KnowledgeRefusal("gone");
        return { title: passage.title, heading: passage.heading, around: passage.around };
    });
}

const folderSchema = z.object({
    connectionId: z.string().uuid().nullable(),
    path: z.string().max(2000).default("")
});

export interface DriveChoice {
    sources: { id: string; name: string }[];
    entries: { name: string; path: string; dir: boolean }[];
}

/** One folder of a storage this account reaches, for picking a source. */
export async function driveFolderAction(input: unknown) {
    const parsed = folderSchema.safeParse(input);
    if (!parsed.success) return invalid;
    return run(false, async (userId): Promise<DriveChoice> => {
        const storage = await import("@/lib/storage-service");
        const sources = (await storage.listAccessibleConnections(userId, await scopeOrgIdFor(userId))).map(
            (connection) => ({ id: connection.id, name: connection.name })
        );
        const { connectionId, path } = parsed.data;
        if (!connectionId) return { sources, entries: [] };
        const authz = await import("@/lib/drive-authz");
        const { isReservedPath } = await import("@/lib/system-paths");
        const { readable } = await import("@/lib/polar/knowledge/extract");
        const driver = await authz.requireDriveDriver(userId, connectionId, path, "read");
        try {
            const allowed = await authz.drivePathFilter(userId, connectionId, "read");
            const page = await driver.list(path);
            const entries = [];
            for (const entry of page.entries.slice(0, 500)) {
                if (entry.kind === "symlink" || isReservedPath(entry.path)) continue;
                if (entry.kind === "file" && !readable(entry.name)) continue;
                if (!(await allowed(entry.path))) continue;
                entries.push({ name: entry.name, path: entry.path, dir: entry.kind === "dir" });
            }
            entries.sort((a, b) => Number(b.dir) - Number(a.dir) || a.name.localeCompare(b.name));
            return { sources, entries };
        } finally {
            await driver.dispose().catch(() => undefined);
        }
    });
}

export async function noteChoicesAction(query: unknown) {
    const parsed = z.string().trim().max(200).safeParse(query);
    if (!parsed.success) return invalid;
    return run(false, (userId) =>
        prisma.note.findMany({
            where: {
                userId,
                archived: false,
                ...(parsed.data ? { title: { contains: parsed.data, mode: "insensitive" as const } } : {})
            },
            orderBy: { updatedAt: "desc" },
            take: 30,
            select: { id: true, title: true }
        })
    );
}

export async function databaseChoicesAction() {
    return run(false, async (userId) => {
        const { listOpenable } = await import("@/lib/data/connections");
        return (await listOpenable(userId))
            .filter((row) => !row.unreachable)
            .map((row) => ({ id: row.id, name: row.name }));
    });
}

export async function tableChoicesAction(connectionId: unknown) {
    const parsed = z.string().min(1).max(100).safeParse(connectionId);
    if (!parsed.success) return invalid;
    return run(false, async (userId) => {
        const { openAddress } = await import("@/lib/data/connections");
        const { withDriver } = await import("@/lib/data/open");
        const address = await openAddress(userId, parsed.data);
        return withDriver({ ...address, readOnly: true }, async (driver) => {
            const out: { namespace: string | null; name: string }[] = [];
            const namespaces = await driver.namespaces();
            for (const namespace of namespaces.slice(0, 20)) {
                for (const relation of await driver.relations(namespace.name)) {
                    out.push({ namespace: relation.namespace, name: relation.name });
                    if (out.length >= 300) return out;
                }
            }
            return out;
        });
    });
}

const attachSchema = z.object({
    target: z.union([
        z.object({ agentId: z.string().uuid() }).strict(),
        z.object({ projectId: z.string().uuid() }).strict(),
        z.object({ threadId: z.string().uuid() }).strict()
    ]),
    ids: z.array(z.string().uuid()).max(20).optional()
});

/** What is attached to a target, and what could be; with `ids`, replaces it. */
export async function attachedKnowledgeAction(input: unknown) {
    const parsed = attachSchema.safeParse(input);
    if (!parsed.success) return invalid;
    const { target, ids } = parsed.data;
    return run(ids !== undefined, async (userId) => {
        if (ids) await service.setAttached(userId, target, ids);
        const [attached, all] = await Promise.all([
            service.attachedKnowledge(userId, [target]),
            service.listKnowledge(userId, await scopeOrgIdFor(userId))
        ]);
        return {
            attached: attached.map((row) => row.id),
            choices: all.map((row) => ({ id: row.id, name: row.name }))
        };
    });
}
