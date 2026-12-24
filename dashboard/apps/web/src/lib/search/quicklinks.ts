/**
 * Quicklinks as the account reads them: its own, then the ones its
 * organizations share. An organization's are changed by the people who run its
 * work (`administeredOrgIds`); everybody else on its roster only opens them.
 */

import { prisma } from "@polaris/db";
import * as core from "@polaris/core";
import * as orgs from "@/lib/orgs/org-service";

const SELECT = {
    id: true,
    userId: true,
    orgId: true,
    name: true,
    link: true,
    icon: true,
    openWith: true,
    alias: true,
    organization: { select: { name: true } }
} as const;

export class QuicklinkRefusal extends Error {
    public constructor(public readonly reason: "aliasTaken" | "tooMany" | "notFound" | "notAllowed") {
        super(reason);
    }
}

interface Row {
    id: string;
    userId: string;
    orgId: string | null;
    name: string;
    link: string;
    icon: string | null;
    openWith: string;
    alias: string | null;
    organization: { name: string } | null;
}

function readRow(row: Row, editableOrgs: ReadonlySet<string>): core.Quicklink {
    const icon = (core.QUICKLINK_ICONS as readonly string[]).includes(row.icon ?? "") ? (row.icon as core.QuicklinkIcon) : null;
    const openWith = (core.QUICKLINK_BROWSERS as readonly string[]).includes(row.openWith)
        ? (row.openWith as core.QuicklinkBrowser)
        : "default";
    return {
        id: row.id,
        name: row.name,
        link: row.link,
        icon,
        openWith,
        alias: row.alias,
        orgId: row.orgId,
        orgName: row.organization?.name ?? null,
        editable: row.orgId ? editableOrgs.has(row.orgId) : true
    };
}

/** The account's own quicklinks, then its organizations', each by name. */
export async function listQuicklinks(actor: orgs.OrgActor): Promise<core.Quicklink[]> {
    const [readable, editable] = await Promise.all([orgs.memberOrgIds(actor.id), orgs.administeredOrgIds(actor)]);
    const rows = await prisma.quicklink.findMany({
        where: { OR: [{ userId: actor.id, orgId: null }, ...(readable.length ? [{ orgId: { in: readable } }] : [])] },
        select: SELECT,
        orderBy: [{ orgId: { sort: "asc", nulls: "first" } }, { name: "asc" }],
        take: core.MAX_QUICKLINKS * (1 + readable.length)
    });
    const editableOrgs = new Set(editable);
    return rows.map((row) => readRow(row, editableOrgs));
}

/** The organizations this account may share a quicklink with, named. */
export async function quicklinkOrgs(actor: orgs.OrgActor): Promise<{ id: string; name: string }[]> {
    return orgs.listAdministeredOrgs(actor);
}

async function requireOwner(actor: orgs.OrgActor, orgId: string | null): Promise<void> {
    if (!orgId) return;
    const allowed = await orgs.administeredOrgIds(actor);
    if (!allowed.includes(orgId)) throw new QuicklinkRefusal("notAllowed");
}

async function checkRoom(actor: orgs.OrgActor, data: core.QuicklinkData, id: string | null, adding: number): Promise<void> {
    const scope = data.orgId ? { orgId: data.orgId } : { userId: actor.id, orgId: null };
    if (data.alias) {
        const taken = await prisma.quicklink.findFirst({
            where: { ...scope, alias: data.alias, ...(id ? { NOT: { id } } : {}) },
            select: { id: true }
        });
        if (taken) throw new QuicklinkRefusal("aliasTaken");
    }
    if (adding > 0) {
        const count = await prisma.quicklink.count({ where: scope });
        if (count + adding > core.MAX_QUICKLINKS) throw new QuicklinkRefusal("tooMany");
    }
}

/**
 * Add one (no id) or change one. Moving a quicklink between the account and an
 * organization needs the right to change it on both sides.
 *
 * @throws QuicklinkRefusal
 */
export async function saveQuicklink(actor: orgs.OrgActor, input: unknown): Promise<core.Quicklink[]> {
    const { id, ...data } = core.quicklinkSaveSchema.parse(input);
    await requireOwner(actor, data.orgId);
    const values = { name: data.name, link: data.link, icon: data.icon, openWith: data.openWith, alias: data.alias, orgId: data.orgId };
    if (!id) {
        await checkRoom(actor, data, null, 1);
        await prisma.quicklink.create({ data: { userId: actor.id, ...values } });
        return listQuicklinks(actor);
    }
    const current = await prisma.quicklink.findUnique({ where: { id }, select: { userId: true, orgId: true } });
    if (!current || (!current.orgId && current.userId !== actor.id)) throw new QuicklinkRefusal("notFound");
    await requireOwner(actor, current.orgId);
    await checkRoom(actor, data, id, current.orgId === data.orgId ? 0 : 1);
    await prisma.quicklink.update({ where: { id }, data: values });
    return listQuicklinks(actor);
}

/** @throws QuicklinkRefusal when it is not there or not this account's to delete. */
export async function deleteQuicklink(actor: orgs.OrgActor, id: string): Promise<core.Quicklink[]> {
    const current = await prisma.quicklink.findUnique({ where: { id }, select: { userId: true, orgId: true } });
    if (!current || (!current.orgId && current.userId !== actor.id)) throw new QuicklinkRefusal("notFound");
    await requireOwner(actor, current.orgId);
    await prisma.quicklink.delete({ where: { id } });
    return listQuicklinks(actor);
}

export interface QuicklinkImport {
    readonly quicklinks: core.Quicklink[];
    readonly added: number;
    /** Already there: same name and link. */
    readonly skipped: number;
    /** Not a quicklink this can open. */
    readonly rejected: number;
}

/**
 * Raycast's import: every entry read on its own, the ones already there (same
 * name and link) skipped, an alias already taken dropped from the entry rather
 * than the entry refused.
 *
 * @throws QuicklinkRefusal when the file would take the account past its limit.
 */
export async function importQuicklinks(actor: orgs.OrgActor, raw: unknown, orgId: string | null): Promise<QuicklinkImport | null> {
    const read = core.readQuicklinkFile(raw);
    if (!read) return null;
    await requireOwner(actor, orgId);
    const scope = orgId ? { orgId } : { userId: actor.id, orgId: null };
    const existing = await prisma.quicklink.findMany({ where: scope, select: { name: true, link: true, alias: true } });
    const seen = new Set(existing.map(core.quicklinkKey));
    const aliases = new Set(existing.flatMap((row) => (row.alias ? [row.alias] : [])));
    const fresh: core.QuicklinkData[] = [];
    for (const entry of read.entries) {
        const key = core.quicklinkKey(entry);
        if (seen.has(key)) continue;
        seen.add(key);
        const alias = entry.alias && !aliases.has(entry.alias) ? entry.alias : null;
        if (alias) aliases.add(alias);
        fresh.push({ ...entry, alias, orgId });
    }
    if (existing.length + fresh.length > core.MAX_QUICKLINKS) throw new QuicklinkRefusal("tooMany");
    if (fresh.length > 0) {
        await prisma.quicklink.createMany({
            data: fresh.map((entry) => ({
                userId: actor.id,
                orgId,
                name: entry.name,
                link: entry.link,
                icon: entry.icon,
                openWith: entry.openWith,
                alias: entry.alias
            }))
        });
    }
    return {
        quicklinks: await listQuicklinks(actor),
        added: fresh.length,
        skipped: read.entries.length - fresh.length,
        rejected: read.rejected
    };
}
