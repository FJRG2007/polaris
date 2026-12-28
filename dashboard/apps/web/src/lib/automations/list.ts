/**
 * The automations table's reads. Searching, narrowing, ordering and paging all
 * happen in the database; a page is read by keyset, so the thousandth costs
 * what the first did.
 */

import * as core from "@polaris/core";
import { shelfWhere } from "./service";
import type { RunActor } from "./types";
import { grantedAutomationIds } from "./access";
import { prisma, type Prisma } from "@polaris/db";
import { grantedSubjects } from "@/lib/access/grants";
import type { AutomationRow, OriginFilter } from "./service";
import { mayEditShelf, mayReadShelf, type Shelf } from "./runner";

export interface AutomationTableRow extends AutomationRow {
    /** The node types of the draft's triggers, each once. */
    readonly triggers: readonly string[];
    /** The apps it belongs to; absent on a list cached before. */
    readonly apps?: readonly string[];
    /** Who made it; null when that account is gone. */
    readonly owner: string | null;
}

export interface AutomationPage {
    readonly items: AutomationTableRow[];
    readonly next: string | null;
}

/** What the table's filters offer, read from the whole shelf rather than one page. */
export interface AutomationFacets {
    readonly total: number;
    readonly canEdit: boolean;
    /** Run by hand, and delete or share; each false for a role without it. */
    readonly canRun: boolean;
    readonly canManage: boolean;
    readonly tags: readonly string[];
    readonly origins: readonly string[];
    readonly folderCounts: Readonly<Record<string, number>>;
}

const COLUMN = { updated: "updatedAt", name: "name", lastRun: "lastRunAt" } as const;

interface Cursor {
    readonly value: string | null;
    readonly id: string;
}

export function encodeCursor(cursor: Cursor): string {
    return Buffer.from(JSON.stringify([cursor.value, cursor.id])).toString("base64url");
}

/** Null for anything this server did not write, which reads from the top. */
export function decodeCursor(raw: string | null, sort: core.AutomationSort): Cursor | null {
    if (!raw) return null;
    try {
        const [value, id] = JSON.parse(Buffer.from(raw, "base64url").toString("utf8"));
        if (typeof id !== "string" || !/^[0-9a-f-]{36}$/i.test(id)) return null;
        if (value === null) return sort === "lastRun" ? { value, id } : null;
        if (typeof value !== "string") return null;
        if (sort !== "name" && Number.isNaN(Date.parse(value))) return null;
        return { value, id };
    } catch {
        return null;
    }
}

/**
 * The rows after a cursor. An automation that never ran has no last run, and
 * those come last in either direction.
 */
export function afterCursor(
    sort: core.AutomationSort,
    direction: "asc" | "desc",
    cursor: Cursor
): Prisma.AutomationWhereInput {
    const column = COLUMN[sort];
    const past = direction === "asc" ? "gt" : "lt";
    const tie = { id: { [past]: cursor.id } };
    if (cursor.value === null) return { lastRunAt: null, ...tie };
    const value = sort === "name" ? cursor.value : new Date(cursor.value);
    return {
        OR: [
            { [column]: { [past]: value } },
            { [column]: value, ...tie },
            ...(sort === "lastRun" ? [{ lastRunAt: null }] : [])
        ]
    };
}

/** The filters as the database reads them. */
export function filterWhere(query: core.AutomationPageQuery): Prisma.AutomationWhereInput[] {
    const where: Prisma.AutomationWhereInput[] = [];
    if (query.search) where.push({ name: { contains: query.search, mode: "insensitive" } });
    if (query.state === "live") where.push({ enabled: true, publishedVersionId: { not: null } });
    if (query.state === "off") where.push({ enabled: false, publishedVersionId: { not: null } });
    if (query.state === "draft") where.push({ publishedVersionId: null });
    if (query.result === "succeeded") where.push({ lastStatus: "succeeded" });
    if (query.result === "failed") where.push({ lastStatus: { in: ["failed", "timedOut"] } });
    if (query.result === "never") where.push({ lastRunAt: null });
    if (query.folder === "none") where.push({ folderId: null });
    else if (query.folder !== "all") where.push({ folderId: query.folder });
    if (query.app)
        where.push({
            OR: [
                { origin: query.app },
                ...core.appNodesOf([query.app]).map((node) => ({
                    draft: { path: ["nodes"], array_contains: [{ type: node.type }] }
                }))
            ]
        });
    if (query.tag) where.push({ tags: { has: query.tag } });
    if (query.trigger)
        where.push({ draft: { path: ["nodes"], array_contains: [{ type: query.trigger }] } });
    return where;
}

/** Which automations this reader is listed, or null for none at all. */
export async function visibleWhere(
    actor: RunActor,
    shelf: Shelf,
    from?: OriginFilter
): Promise<{ where: Prisma.AutomationWhereInput; canEdit: boolean } | null> {
    const granted = actor.scoped ? await grantedAutomationIds(actor) : null;
    if (!granted && !(await mayReadShelf(actor, shelf))) return null;
    // Automations shared with this reader are listed on their personal shelf.
    const lent =
        !granted && !shelf.orgId && !from
            ? [...(await grantedSubjects(actor.id, "automation.automation")).keys()]
            : [];
    const scope = granted
        ? { id: { in: granted }, userId: actor.id, orgId: null }
        : lent.length
          ? { OR: [shelfWhere(shelf), { id: { in: lent } }] }
          : shelfWhere(shelf);
    const origin = from
        ? { origin: from.origin, ...(from.originRef ? { originRef: from.originRef } : {}) }
        : {};
    return {
        where: { AND: [scope, origin] },
        canEdit: granted ? false : await mayEditShelf(actor, shelf)
    };
}

/** The app that made it and the apps whose nodes its draft uses. */
function appsOf(origin: string | null | undefined, draft: unknown): string[] {
    const nodes = (draft as { nodes?: unknown } | null)?.nodes;
    const used = (Array.isArray(nodes) ? nodes : []).flatMap((node) => {
        const type = (node as { type?: unknown } | null)?.type;
        if (typeof type !== "string" || !type.includes(".")) return [];
        const app = type.slice(0, type.indexOf("."));
        return app === "core" ? [] : [app];
    });
    return [...new Set([...(origin ? [origin] : []), ...used])];
}

function triggersOf(draft: unknown): string[] {
    const nodes = (draft as { nodes?: unknown } | null)?.nodes;
    if (!Array.isArray(nodes)) return [];
    const types = nodes.flatMap((node) => {
        const type = (node as { type?: unknown } | null)?.type;
        return typeof type === "string" && core.nodeRole(type) === "trigger" ? [type] : [];
    });
    return [...new Set(types)];
}

export async function automationPage(
    actor: RunActor,
    shelf: Shelf,
    query: core.AutomationPageQuery,
    from?: OriginFilter
): Promise<AutomationPage> {
    const visible = await visibleWhere(actor, shelf, from);
    if (!visible) return { items: [], next: null };
    const column = COLUMN[query.sort];
    const cursor = decodeCursor(query.cursor, query.sort);
    const rows = await prisma.automation.findMany({
        where: {
            AND: [
                visible.where,
                ...filterWhere(query),
                ...(cursor ? [afterCursor(query.sort, query.direction, cursor)] : [])
            ]
        },
        orderBy: [
            column === "lastRunAt"
                ? { lastRunAt: { sort: query.direction, nulls: "last" } }
                : { [column]: query.direction },
            { id: query.direction }
        ],
        take: query.limit + 1,
        select: {
            id: true,
            name: true,
            description: true,
            enabled: true,
            publishedVersionId: true,
            mode: true,
            lastRunAt: true,
            lastStatus: true,
            updatedAt: true,
            folderId: true,
            tags: true,
            orgId: true,
            userId: true,
            createdById: true,
            origin: true,
            originRef: true,
            draft: true
        }
    });
    const page = rows.slice(0, query.limit);
    const last = rows.length > query.limit ? page.at(-1) : undefined;
    const lastValue = !last
        ? null
        : query.sort === "name"
          ? last.name
          : ((query.sort === "updated" ? last.updatedAt : last.lastRunAt)?.toISOString() ?? null);
    const live = page.flatMap((row) =>
        row.enabled && row.publishedVersionId ? [row.publishedVersionId] : []
    );
    const manual = live.length
        ? await prisma.automationTrigger.findMany({
              where: {
                  automationId: { in: page.map((row) => row.id) },
                  versionId: { in: live },
                  eventType: "core.manual"
              },
              select: { versionId: true }
          })
        : [];
    const runnable = new Set(manual.map((trigger) => trigger.versionId));
    const makers = [...new Set(page.flatMap((row) => (row.createdById ? [row.createdById] : [])))];
    const people = makers.length
        ? await prisma.user.findMany({
              where: { id: { in: makers } },
              select: { id: true, name: true },
              take: makers.length
          })
        : [];
    const names = new Map(people.map((person) => [person.id, person.name]));
    const own = (row: { orgId: string | null; userId: string | null }) =>
        shelf.orgId ? row.orgId === shelf.orgId : !row.orgId && row.userId === shelf.userId;
    return {
        next: last ? encodeCursor({ value: lastValue, id: last.id }) : null,
        items: page.map((row) => ({
            id: row.id,
            name: row.name,
            description: row.description,
            enabled: row.enabled,
            published: row.publishedVersionId !== null,
            mode: row.mode,
            lastRunAt: row.lastRunAt?.toISOString() ?? null,
            lastStatus: row.lastStatus,
            updatedAt: row.updatedAt.toISOString(),
            // A shared one is not filed in this reader's folders.
            folderId: own(row) ? row.folderId : null,
            tags: row.tags ?? [],
            origin: row.origin ?? null,
            originRef: row.originRef ?? null,
            triggers: triggersOf(row.draft),
            apps: appsOf(row.origin, row.draft),
            owner: row.createdById ? (names.get(row.createdById) ?? null) : null,
            ...(own(row) ? {} : { shared: true }),
            runnable:
                row.enabled &&
                row.publishedVersionId !== null &&
                runnable.has(row.publishedVersionId)
        }))
    };
}

export async function automationFacets(
    actor: RunActor,
    shelf: Shelf,
    from?: OriginFilter
): Promise<AutomationFacets> {
    const visible = await visibleWhere(actor, shelf, from);
    if (!visible) return { total: 0, canEdit: false, canRun: false, canManage: false, tags: [], origins: [], folderCounts: {} };
    const rows = await prisma.automation.findMany({
        where: visible.where,
        // A shelf holds at most this many; shared ones ride within it.
        take: core.AUTOMATION_LIMITS.perShelf,
        select: { tags: true, origin: true, folderId: true, draft: true }
    });
    const folderCounts: Record<string, number> = {};
    for (const row of rows)
        if (row.folderId) folderCounts[row.folderId] = (folderCounts[row.folderId] ?? 0) + 1;
    return {
        total: rows.length,
        canEdit: visible.canEdit,
        canRun: !actor.scoped && (await mayEditShelf(actor, shelf, "run")),
        canManage: !actor.scoped && (await mayEditShelf(actor, shelf, "manage")),
        tags: [...new Set(rows.flatMap((row) => row.tags ?? []))].sort(),
        origins: [...new Set(rows.flatMap((row) => appsOf(row.origin, row.draft)))],
        folderCounts
    };
}
