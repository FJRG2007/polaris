/**
 * Comet's snippets as the account reads them: its own, then the ones its
 * organizations share. Who may change an organization's is the same rule as for
 * its quicklinks (`quicklinks.ts`): the people who run its work.
 */

import { prisma } from "@polaris/db";
import * as core from "@polaris/core";
import * as orgs from "@/lib/orgs/org-service";

const SELECT = { id: true, orgId: true, name: true, text: true, keyword: true, organization: { select: { name: true } } } as const;

export class SnippetRefusal extends Error {
    public constructor(public readonly reason: "keywordTaken" | "tooMany" | "notFound" | "notAllowed") {
        super(reason);
    }
}

export async function listSnippets(actor: orgs.OrgActor): Promise<core.LauncherSnippet[]> {
    const [readable, editable] = await Promise.all([orgs.memberOrgIds(actor.id), orgs.administeredOrgIds(actor)]);
    const rows = await prisma.launcherSnippet.findMany({
        where: { OR: [{ userId: actor.id, orgId: null }, ...(readable.length ? [{ orgId: { in: readable } }] : [])] },
        select: SELECT,
        orderBy: [{ orgId: { sort: "asc", nulls: "first" } }, { name: "asc" }],
        take: core.MAX_SNIPPETS * (1 + readable.length)
    });
    const editableOrgs = new Set(editable);
    return rows.map((row) => ({
        id: row.id,
        name: row.name,
        text: row.text,
        keyword: row.keyword,
        orgId: row.orgId,
        orgName: row.organization?.name ?? null,
        editable: row.orgId ? editableOrgs.has(row.orgId) : true
    }));
}

async function requireOwner(actor: orgs.OrgActor, orgId: string | null): Promise<void> {
    if (orgId && !(await orgs.administeredOrgIds(actor)).includes(orgId)) throw new SnippetRefusal("notAllowed");
}

async function checkRoom(actor: orgs.OrgActor, data: core.SnippetData, id: string | null, adding: number): Promise<void> {
    const scope = data.orgId ? { orgId: data.orgId } : { userId: actor.id, orgId: null };
    if (data.keyword) {
        const taken = await prisma.launcherSnippet.findFirst({
            where: { ...scope, keyword: data.keyword, ...(id ? { NOT: { id } } : {}) },
            select: { id: true }
        });
        if (taken) throw new SnippetRefusal("keywordTaken");
    }
    if (adding > 0 && (await prisma.launcherSnippet.count({ where: scope })) + adding > core.MAX_SNIPPETS) {
        throw new SnippetRefusal("tooMany");
    }
}

async function requireEditable(actor: orgs.OrgActor, id: string): Promise<{ orgId: string | null }> {
    const current = await prisma.launcherSnippet.findUnique({ where: { id }, select: { userId: true, orgId: true } });
    if (!current || (!current.orgId && current.userId !== actor.id)) throw new SnippetRefusal("notFound");
    await requireOwner(actor, current.orgId);
    return current;
}

/** Add one (no id) or change one. @throws SnippetRefusal */
export async function saveSnippet(actor: orgs.OrgActor, input: unknown): Promise<core.LauncherSnippet[]> {
    const { id, ...data } = core.snippetSaveSchema.parse(input);
    await requireOwner(actor, data.orgId);
    if (!id) {
        await checkRoom(actor, data, null, 1);
        await prisma.launcherSnippet.create({ data: { userId: actor.id, ...data } });
    } else {
        const current = await requireEditable(actor, id);
        await checkRoom(actor, data, id, current.orgId === data.orgId ? 0 : 1);
        await prisma.launcherSnippet.update({ where: { id }, data });
    }
    return listSnippets(actor);
}

/** @throws SnippetRefusal */
export async function deleteSnippet(actor: orgs.OrgActor, id: string): Promise<core.LauncherSnippet[]> {
    await requireEditable(actor, id);
    await prisma.launcherSnippet.delete({ where: { id } });
    return listSnippets(actor);
}

/**
 * Raycast's import: snippets already there (same name and text) skipped, a
 * keyword already in use dropped from the entry, as Raycast does.
 *
 * @throws SnippetRefusal when the file would take the account past its limit.
 */
export async function importSnippets(
    actor: orgs.OrgActor,
    raw: unknown,
    orgId: string | null
): Promise<{ snippets: core.LauncherSnippet[]; added: number; skipped: number; rejected: number } | null> {
    const read = core.readSnippetFile(raw);
    if (!read) return null;
    await requireOwner(actor, orgId);
    const scope = orgId ? { orgId } : { userId: actor.id, orgId: null };
    const existing = await prisma.launcherSnippet.findMany({ where: scope, select: { name: true, text: true, keyword: true } });
    const seen = new Set(existing.map(core.snippetKey));
    const keywords = new Set(existing.flatMap((row) => (row.keyword ? [row.keyword] : [])));
    const fresh: core.SnippetData[] = [];
    for (const entry of read.entries) {
        const key = core.snippetKey(entry);
        if (seen.has(key)) continue;
        seen.add(key);
        const keyword = entry.keyword && !keywords.has(entry.keyword) ? entry.keyword : null;
        if (keyword) keywords.add(keyword);
        fresh.push({ ...entry, keyword, orgId });
    }
    if (existing.length + fresh.length > core.MAX_SNIPPETS) throw new SnippetRefusal("tooMany");
    if (fresh.length > 0) await prisma.launcherSnippet.createMany({ data: fresh.map((entry) => ({ userId: actor.id, ...entry })) });
    return { snippets: await listSnippets(actor), added: fresh.length, skipped: read.entries.length - fresh.length, rejected: read.rejected };
}
