/**
 * Drive limits as stored: the instance defaults, the overrides, a user's
 * resolved limits and usage, and the allowance an upload is held to.
 *
 * Usage is the bytes of the items a user put in Drive through Polaris
 * (`DriveItemMeta.size` beside `creatorId`), which follows an item through a
 * move and is cleared when Polaris deletes it for good. Items written before
 * sizes were recorded, or added to a storage outside Polaris, do not count.
 *
 * Server-only.
 */

import * as limits from "./limits";
import { prisma } from "@polaris/db";
import { getSetting, setSetting } from "@/lib/setting-store";

/** The Setting key the instance defaults live under. */
export const DRIVE_LIMITS_SETTING = "drive.limits";

/** The instance's defaults, key by key over the code defaults. */
export async function instanceDefaults(): Promise<limits.DriveLimitLayer> {
    return limits.parseLayer(await getSetting(DRIVE_LIMITS_SETTING));
}

export async function saveInstanceDefaults(layer: limits.DriveLimitLayer): Promise<void> {
    const parsed = limits.driveLimitLayerSchema.parse(layer);
    await setSetting(DRIVE_LIMITS_SETTING, Object.keys(parsed).length ? JSON.stringify(parsed) : null);
}

/** What applies to one user, with where each limit came from. */
export async function limitsForUser(userId: string): Promise<limits.ResolvedLimits> {
    const [defaults, roles, groups, orgs] = await Promise.all([
        instanceDefaults(),
        prisma.userRole.findMany({ where: { userId }, select: { roleId: true }, take: 200 }),
        prisma.groupMember.findMany({ where: { userId }, select: { groupId: true }, take: 500 }),
        prisma.organizationMember.findMany({ where: { userId }, select: { orgId: true }, take: 500 })
    ]);
    const subjects = [
        userId,
        ...roles.map((row) => row.roleId),
        ...groups.map((row) => row.groupId),
        ...orgs.map((row) => row.orgId)
    ];
    const rows = await prisma.driveLimitOverride.findMany({
        where: { subjectId: { in: subjects } },
        select: { scope: true, subjectId: true, limits: true }
    });
    const wanted: Record<limits.DriveLimitScope, Set<string>> = {
        user: new Set([userId]),
        role: new Set(roles.map((row) => row.roleId)),
        group: new Set(groups.map((row) => row.groupId)),
        org: new Set(orgs.map((row) => row.orgId))
    };
    const levels: Partial<Record<limits.DriveLimitScope, limits.DriveLimitLayer[]>> = {};
    for (const row of rows) {
        const scope = row.scope as limits.DriveLimitScope;
        if (!wanted[scope]?.has(row.subjectId)) continue;
        (levels[scope] ??= []).push(limits.parseLayer(row.limits));
    }
    return limits.resolveDriveLimits(defaults, levels);
}

/** Bytes this user has in Drive, as Polaris recorded them. */
export async function usageFor(userId: string): Promise<number> {
    const total = await prisma.driveItemMeta.aggregate({
        where: { creatorId: userId, size: { not: null } },
        _sum: { size: true }
    });
    return Number(total._sum.size ?? 0n);
}

/** The bytes one item counted for when it was last written, or 0. */
export async function recordedSize(connectionId: string, path: string): Promise<number> {
    const row = await prisma.driveItemMeta.findUnique({
        where: { connectionId_path: { connectionId, path } },
        select: { size: true }
    });
    return Number(row?.size ?? 0n);
}

/**
 * What one upload may carry. Asked only when a cap applies to the user, so an
 * install with no limits set pays one settings read and nothing else.
 */
export async function uploadAllowanceFor(
    userId: string,
    options: { readonly connectionId?: string; readonly path?: string; readonly writtenBefore?: number } = {}
): Promise<{ maxBytes: number | null; reason: limits.UploadRefusal | null }> {
    const { limits: resolved } = await limitsForUser(userId);
    if (resolved.storageBytes === null && resolved.maxFileBytes === null)
        return { maxBytes: null, reason: null };
    const usage = resolved.storageBytes === null ? 0 : await usageFor(userId);
    const replacing =
        resolved.storageBytes !== null && options.connectionId && options.path
            ? await recordedSize(options.connectionId, options.path)
            : 0;
    return limits.uploadAllowance(resolved, usage, {
        ...(options.writtenBefore !== undefined ? { writtenBefore: options.writtenBefore } : {}),
        replacing
    });
}

/** Quick send's cap per transfer for this user, or null for none. */
export async function transferCapFor(userId: string): Promise<number | null> {
    return (await limitsForUser(userId)).limits.transferBytes;
}

/** Drop the recorded sizes of an item and everything under it, once Polaris
 *  has deleted it for good. */
export async function forgetItemSizes(connectionId: string, path: string): Promise<void> {
    await prisma.driveItemMeta.updateMany({
        where: {
            connectionId,
            size: { not: null },
            OR: [{ path }, { path: { startsWith: path ? `${path}/` : "" } }]
        },
        data: { size: null }
    });
}

/** One override as the admin table shows it. */
export interface OverrideView {
    readonly id: string;
    readonly scope: limits.DriveLimitScope;
    readonly subjectId: string;
    readonly subjectName: string;
    readonly limits: limits.DriveLimitLayer;
}

const PAGE = 50;

/** The names of the subjects of some overrides, one query per kind. */
async function subjectNames(
    rows: readonly { scope: string; subjectId: string }[]
): Promise<Map<string, string>> {
    const ids = (scope: string) => rows.filter((row) => row.scope === scope).map((row) => row.subjectId);
    const [users, groups, roles, orgs] = await Promise.all([
        ids("user").length
            ? prisma.user.findMany({ where: { id: { in: ids("user") } }, select: { id: true, name: true, email: true } })
            : [],
        ids("group").length
            ? prisma.group.findMany({ where: { id: { in: ids("group") } }, select: { id: true, name: true } })
            : [],
        ids("role").length
            ? prisma.role.findMany({ where: { id: { in: ids("role") } }, select: { id: true, name: true } })
            : [],
        ids("org").length
            ? prisma.organization.findMany({ where: { id: { in: ids("org") } }, select: { id: true, name: true } })
            : []
    ]);
    return new Map<string, string>([
        ...users.map((one) => [one.id, one.name || one.email] as [string, string]),
        ...groups.map((one) => [one.id, one.name] as [string, string]),
        ...roles.map((one) => [one.id, one.name] as [string, string]),
        ...orgs.map((one) => [one.id, one.name] as [string, string])
    ]);
}

/** A page of overrides, newest first, after `cursor`. */
export async function listOverrides(cursor?: string | null): Promise<{ rows: OverrideView[]; next: string | null }> {
    const found = await prisma.driveLimitOverride.findMany({
        orderBy: { id: "desc" },
        take: PAGE + 1,
        ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
        select: { id: true, scope: true, subjectId: true, limits: true }
    });
    const page = found.slice(0, PAGE);
    const names = await subjectNames(page);
    return {
        rows: page.map((row) => ({
            id: row.id,
            scope: row.scope as limits.DriveLimitScope,
            subjectId: row.subjectId,
            subjectName: names.get(row.subjectId) ?? row.subjectId,
            limits: limits.parseLayer(row.limits)
        })),
        next: found.length > PAGE ? (page.at(-1)?.id ?? null) : null
    };
}

/** Refuse a subject that is not one. */
async function subjectExists(scope: limits.DriveLimitScope, id: string): Promise<boolean> {
    const where = { where: { id }, select: { id: true } } as const;
    if (scope === "user") return Boolean(await prisma.user.findUnique(where));
    if (scope === "group") return Boolean(await prisma.group.findUnique(where));
    if (scope === "role") return Boolean(await prisma.role.findUnique(where));
    return Boolean(await prisma.organization.findUnique(where));
}

export class DriveLimitRefused extends Error {}

export async function saveOverride(input: limits.DriveLimitOverrideInput): Promise<void> {
    const parsed = limits.driveLimitOverrideInputSchema.parse(input);
    if (!(await subjectExists(parsed.scope, parsed.subjectId))) throw new DriveLimitRefused("noSubject");
    const value = JSON.stringify(parsed.limits);
    await prisma.driveLimitOverride.upsert({
        where: { scope_subjectId: { scope: parsed.scope, subjectId: parsed.subjectId } },
        create: { scope: parsed.scope, subjectId: parsed.subjectId, limits: value },
        update: { limits: value }
    });
}

export async function deleteOverride(id: string): Promise<void> {
    await prisma.driveLimitOverride.deleteMany({ where: { id } });
}

/** Subjects an override can be given to, found by name on the server. */
export async function searchSubjects(
    scope: limits.DriveLimitScope,
    query: string
): Promise<{ id: string; name: string }[]> {
    const q = query.trim().slice(0, 100);
    const contains = { contains: q, mode: "insensitive" as const };
    const take = 20;
    if (scope === "user") {
        const users = await prisma.user.findMany({
            where: q ? { OR: [{ name: contains }, { email: contains }] } : {},
            select: { id: true, name: true, email: true },
            orderBy: { name: "asc" },
            take
        });
        return users.map((one) => ({ id: one.id, name: one.name ? `${one.name} (${one.email})` : one.email }));
    }
    const where = q ? { name: contains } : {};
    const select = { id: true, name: true } as const;
    if (scope === "group") return prisma.group.findMany({ where, select, orderBy: { name: "asc" }, take });
    if (scope === "role") return prisma.role.findMany({ where, select, orderBy: { name: "asc" }, take });
    return prisma.organization.findMany({ where, select, orderBy: { name: "asc" }, take });
}
