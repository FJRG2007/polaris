/**
 * Drive limits as stored: the instance defaults, the overrides, a user's
 * resolved limits and usage, and the allowance an upload is held to.
 *
 * Usage is the bytes of the items a user put in Drive through Polaris
 * (`DriveItemMeta.size` beside `creatorId`). It follows an item through a move
 * and into the bin and back, and drops to zero when Polaris deletes the item for
 * good. Items Polaris created before sizes were recorded are measured in the
 * background (`backfillItemSizes`) once any storage cap is set; items added to a
 * storage outside Polaris have no creator and do not count.
 *
 * Server-only.
 */

import * as limits from "./limits";
import { prisma, type Prisma } from "@polaris/db";
import { getDriver } from "@/lib/storage-service";
import type { StorageDriver } from "@polaris/storage";
import { getSetting, setSetting } from "@/lib/setting-store";

/** The Setting key the instance defaults live under. */
export const DRIVE_LIMITS_SETTING = "drive.limits";

/** The instance's defaults, key by key over the code defaults. */
export async function instanceDefaults(): Promise<limits.DriveLimitLayer> {
    return limits.parseLayer(await getSetting(DRIVE_LIMITS_SETTING));
}

export async function saveInstanceDefaults(layer: limits.DriveLimitLayer): Promise<void> {
    const parsed = limits.driveLimitLayerSchema.parse(layer);
    await setSetting(
        DRIVE_LIMITS_SETTING,
        Object.keys(parsed).length ? JSON.stringify(parsed) : null
    );
}

/**
 * What applies to one user, with where each limit came from.
 *
 * An install with no override at all pays the settings read and one indexed
 * existence check; the user's roles, groups and organizations are read only
 * once some override exists that could apply to them.
 */
export async function limitsForUser(userId: string): Promise<limits.ResolvedLimits> {
    const [defaults, anyOverride] = await Promise.all([
        instanceDefaults(),
        prisma.driveLimitOverride.findFirst({ select: { id: true } })
    ]);
    if (!anyOverride) return limits.resolveDriveLimits(defaults, {});
    const [roles, groups, orgs] = await Promise.all([
        prisma.userRole.findMany({ where: { userId }, select: { roleId: true }, take: 200 }),
        prisma.groupMember.findMany({ where: { userId }, select: { groupId: true }, take: 500 }),
        prisma.organizationMember.findMany({
            where: { userId },
            select: { orgId: true },
            take: 500
        })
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

type MetaDb = Pick<Prisma.TransactionClient, "driveItemMeta">;

/** Bytes this user has in Drive, as Polaris recorded them. */
export async function usageFor(userId: string, db: MetaDb = prisma): Promise<number> {
    const total = await db.driveItemMeta.aggregate({
        where: { creatorId: userId, size: { not: null } },
        _sum: { size: true }
    });
    return Number(total._sum.size ?? 0n);
}

/** The bytes one item counts for in this user's usage, or 0 when it counts
 *  for somebody else or was never recorded. */
export async function recordedSize(
    connectionId: string,
    path: string,
    userId: string,
    db: MetaDb = prisma
): Promise<number> {
    const row = await db.driveItemMeta.findUnique({
        where: { connectionId_path: { connectionId, path } },
        select: { size: true, creatorId: true }
    });
    return row?.creatorId === userId ? Number(row.size ?? 0n) : 0;
}

/** How long a reservation outlives a write that never released it (the
 *  process went away mid-write). Long enough for a large file on a slow link. */
const RESERVATION_TTL_MS = 6 * 60 * 60 * 1000;

/** What one write may carry, held for it until it has landed and been counted. */
export interface UploadReservation {
    /** The most bytes the write may carry; null for no cap. */
    readonly maxBytes: number | null;
    readonly reason: limits.UploadRefusal | null;
    /** True when the declared size is already known not to fit. */
    readonly refused: boolean;
    /** Give the held room back. Safe to call more than once; never throws. */
    release(): Promise<void>;
}

const NOTHING_HELD = async (): Promise<void> => undefined;

/**
 * Check and hold room for one write, so writes running at once cannot each see
 * the same room left.
 *
 * Under a storage cap the check runs under a per-user advisory lock, counting
 * what other writes still hold, and what this write may carry is held until
 * `release`: its declared size, or the whole room left when it declares none.
 * The caller records the landed size, then releases. With no storage cap
 * nothing is held and nothing is locked.
 *
 * `connectionId` and `path` name the file being overwritten, whose own bytes
 * come back once it is replaced. `declared` may be a function, measured only
 * when a cap applies, so a copied folder is walked only then. `storageOnly`
 * ignores the per-file cap, for writes that are not one uploaded file (copies,
 * accepted transfers).
 */
export async function reserveUpload(
    userId: string,
    options: {
        readonly connectionId?: string;
        readonly path?: string;
        readonly writtenBefore?: number;
        readonly declared: number | null | (() => Promise<number>);
        readonly storageOnly?: boolean;
    }
): Promise<UploadReservation> {
    const { limits: resolved } = await limitsForUser(userId);
    const capped = {
        storageBytes: resolved.storageBytes,
        maxFileBytes: options.storageOnly ? null : resolved.maxFileBytes
    };
    if (capped.storageBytes === null && capped.maxFileBytes === null)
        return { maxBytes: null, reason: null, refused: false, release: NOTHING_HELD };
    const declared =
        typeof options.declared === "function" ? await options.declared() : options.declared;
    const before =
        options.writtenBefore !== undefined ? { writtenBefore: options.writtenBefore } : {};

    if (capped.storageBytes === null) {
        const allowance = limits.uploadAllowance(capped, 0, before);
        return {
            ...allowance,
            refused: limits.refusesUpfront(allowance, declared),
            release: NOTHING_HELD
        };
    }

    const held = await prisma.$transaction(async (tx) => {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`polaris.drive.storage:${userId}`}))`;
        const now = new Date();
        await tx.driveUploadReservation.deleteMany({ where: { userId, expiresAt: { lte: now } } });
        const [usage, others, replacing] = await Promise.all([
            usageFor(userId, tx),
            tx.driveUploadReservation.aggregate({
                where: { userId, expiresAt: { gt: now } },
                _sum: { bytes: true }
            }),
            options.connectionId && options.path
                ? recordedSize(options.connectionId, options.path, userId, tx)
                : Promise.resolve(0)
        ]);
        const allowance = limits.uploadAllowance(capped, usage + Number(others._sum.bytes ?? 0n), {
            ...before,
            replacing
        });
        if (limits.refusesUpfront(allowance, declared)) return { allowance, id: null, bytes: 0 };
        const room = allowance.maxBytes ?? 0;
        const bytes = declared === null ? room : Math.min(declared, room);
        const row = await tx.driveUploadReservation.create({
            data: {
                userId,
                bytes: BigInt(bytes),
                expiresAt: new Date(now.getTime() + RESERVATION_TTL_MS)
            },
            select: { id: true }
        });
        return { allowance, id: row.id, bytes };
    });

    const { allowance, id } = held;
    if (!id)
        return {
            maxBytes: allowance.maxBytes,
            reason: allowance.reason,
            refused: true,
            release: NOTHING_HELD
        };
    return {
        maxBytes: held.bytes,
        reason: allowance.reason,
        refused: false,
        release: async () => {
            await prisma.driveUploadReservation
                .deleteMany({ where: { id } })
                .catch(() => undefined);
        }
    };
}

/** Bytes under a path on a storage: the file's own size, or every file under a
 *  folder, walked page by page. */
export async function measureTree(
    driver: Pick<StorageDriver, "stat" | "list">,
    path: string
): Promise<number> {
    const root = await driver.stat(path);
    if (root.kind !== "dir") return Number(root.size);
    let total = 0;
    const walk = async (folder: string): Promise<void> => {
        let cursor: string | undefined;
        do {
            const page = await driver.list(folder, cursor ? { cursor } : undefined);
            for (const entry of page.entries) {
                if (entry.kind === "dir") await walk(entry.path);
                else if (entry.kind === "file") total += Number(entry.size);
            }
            cursor = page.nextCursor;
        } while (cursor);
    };
    await walk(path);
    return total;
}

/** Quick send's cap per transfer for this user, or null for none. */
export async function transferCapFor(userId: string): Promise<number | null> {
    return (await limitsForUser(userId)).limits.transferBytes;
}

/** Drop the recorded sizes of an item and everything under it to zero, once
 *  Polaris has deleted it for good. Zero rather than unknown, so the backfill
 *  never measures a path a deleted item left behind. */
export async function forgetItemSizes(connectionId: string, path: string): Promise<void> {
    await prisma.driveItemMeta.updateMany({
        where: {
            connectionId,
            OR: [{ path }, { path: { startsWith: path ? `${path}/` : "" } }]
        },
        data: { size: 0n }
    });
}

/**
 * Carry the recorded sizes (and who they count for) of everything under `from`
 * over to the same places under `to`, after the storage moved the item there:
 * into the bin, back out of it, or a folder moved or renamed. The item's own
 * row is carried too, unless something already moved it.
 *
 * What is left at `from` drops to zero, so nothing is counted twice. A row
 * already at a destination path takes the carried size, since the item the
 * storage just put there is the one it describes.
 */
export async function moveItemSizes(connectionId: string, from: string, to: string): Promise<void> {
    if (!from || from === to) return;
    const prefix = `${from}/`;
    const like = `${from.replace(/[\\%_]/g, (char) => `\\${char}`)}/%`;
    await prisma.$transaction([
        prisma.$executeRaw`
            INSERT INTO "DriveItemMeta" ("id", "ownerId", "connectionId", "path", "creatorId", "size", "updatedAt")
            SELECT gen_random_uuid(), "ownerId", "connectionId",
                   ${to} || substr("path", char_length(${from}) + 1), "creatorId", "size", now()
            FROM "DriveItemMeta"
            WHERE "connectionId" = ${connectionId}::uuid
              AND "size" IS NOT NULL
              AND ("path" = ${from} OR "path" LIKE ${like})
            ON CONFLICT ("connectionId", "path")
            DO UPDATE SET "creatorId" = EXCLUDED."creatorId", "size" = EXCLUDED."size", "updatedAt" = now()`,
        prisma.driveItemMeta.updateMany({
            where: {
                connectionId,
                size: { not: null },
                OR: [{ path: from }, { path: { startsWith: prefix } }]
            },
            data: { size: 0n }
        })
    ]);
}

/** Rows measured per pass of the backfill. */
const BACKFILL_BATCH = 200;

/**
 * Measure the items Polaris created before sizes were recorded, a batch per
 * pass, so a storage cap counts what people already keep and not only what
 * they upload from now on.
 *
 * Runs only while some storage cap is set: an install that caps nothing never
 * has its storages walked for it. A folder, or an item no longer there,
 * measures as zero. A storage that cannot be reached leaves its rows unknown
 * and at the back of the queue, to be tried again on a later pass.
 */
export async function backfillItemSizes(): Promise<number> {
    const [defaults, capped] = await Promise.all([
        instanceDefaults(),
        prisma.driveLimitOverride.findFirst({
            where: {
                limits: { contains: '"storageBytes":' },
                NOT: { limits: { contains: '"storageBytes":null' } }
            },
            select: { id: true }
        })
    ]);
    if (!capped && (defaults.storageBytes ?? null) === null) return 0;

    const rows = await prisma.driveItemMeta.findMany({
        where: { creatorId: { not: null }, size: null },
        select: { id: true, ownerId: true, connectionId: true, path: true },
        orderBy: { updatedAt: "asc" },
        take: BACKFILL_BATCH
    });
    const byConnection = new Map<string, typeof rows>();
    for (const row of rows)
        byConnection.set(row.connectionId, [...(byConnection.get(row.connectionId) ?? []), row]);

    let measured = 0;
    for (const items of byConnection.values()) {
        const first = items[0];
        if (!first) continue;
        let driver: StorageDriver;
        try {
            driver = await getDriver(first.connectionId, first.ownerId);
        } catch {
            await prisma.driveItemMeta
                .updateMany({
                    where: { id: { in: items.map((item) => item.id) } },
                    data: { size: null }
                })
                .catch(() => undefined);
            continue;
        }
        try {
            for (const item of items) {
                let size: bigint | null;
                try {
                    const stat = await driver.stat(item.path);
                    size = stat.kind === "file" ? stat.size : 0n;
                } catch (caught) {
                    size = (caught as { code?: string } | null)?.code === "not_found" ? 0n : null;
                }
                await prisma.driveItemMeta
                    .updateMany({ where: { id: item.id, size: null }, data: { size } })
                    .catch(() => undefined);
                if (size !== null) measured += 1;
            }
        } finally {
            await driver.dispose().catch(() => undefined);
        }
    }
    return measured;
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
/** Subjects of each kind a search of the overrides matches against. */
const SEARCH_SUBJECTS = 200;

/** The names of the subjects of some overrides, keyed `scope:id`, one query
 *  per kind. */
async function subjectNames(
    rows: readonly { scope: string; subjectId: string }[]
): Promise<Map<string, string>> {
    const ids = (scope: string) =>
        rows.filter((row) => row.scope === scope).map((row) => row.subjectId);
    const [users, groups, roles, orgs] = await Promise.all([
        ids("user").length
            ? prisma.user.findMany({
                  where: { id: { in: ids("user") } },
                  select: { id: true, name: true, email: true }
              })
            : [],
        ids("group").length
            ? prisma.group.findMany({
                  where: { id: { in: ids("group") } },
                  select: { id: true, name: true }
              })
            : [],
        ids("role").length
            ? prisma.role.findMany({
                  where: { id: { in: ids("role") } },
                  select: { id: true, name: true }
              })
            : [],
        ids("org").length
            ? prisma.organization.findMany({
                  where: { id: { in: ids("org") } },
                  select: { id: true, name: true }
              })
            : []
    ]);
    return new Map<string, string>([
        ...users.map((one) => [`user:${one.id}`, one.name || one.email] as [string, string]),
        ...groups.map((one) => [`group:${one.id}`, one.name] as [string, string]),
        ...roles.map((one) => [`role:${one.id}`, one.name] as [string, string]),
        ...orgs.map((one) => [`org:${one.id}`, one.name] as [string, string])
    ]);
}

/** Ids of the users, groups, roles and organizations named like `q`. */
async function searchSubjectIds(q: string): Promise<string[]> {
    const contains = { contains: q, mode: "insensitive" as const };
    const take = SEARCH_SUBJECTS;
    const select = { id: true } as const;
    const found = await Promise.all([
        prisma.user.findMany({
            where: { OR: [{ name: contains }, { email: contains }] },
            select,
            take
        }),
        prisma.group.findMany({ where: { name: contains }, select, take }),
        prisma.role.findMany({ where: { name: contains }, select, take }),
        prisma.organization.findMany({ where: { name: contains }, select, take })
    ]);
    return found.flat().map((row) => row.id);
}

/**
 * A page of overrides, newest first, after `cursor`; with `query`, only those
 * whose user, group, role or organization is named like it, searched on the
 * server. An override whose subject no longer exists applies to nobody, and is
 * removed here instead of being listed.
 */
export async function listOverrides(
    cursor?: string | null,
    query?: string | null
): Promise<{ rows: OverrideView[]; next: string | null }> {
    const q = (query ?? "").trim().slice(0, 100);
    let where: Prisma.DriveLimitOverrideWhereInput = {};
    if (q) {
        const subjects = await searchSubjectIds(q);
        if (subjects.length === 0) return { rows: [], next: null };
        where = { subjectId: { in: subjects } };
    }
    const found = await prisma.driveLimitOverride.findMany({
        where,
        orderBy: { id: "desc" },
        take: PAGE + 1,
        ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
        select: { id: true, scope: true, subjectId: true, limits: true }
    });
    const page = found.slice(0, PAGE);
    const names = await subjectNames(page);
    const nameOf = (row: { scope: string; subjectId: string }) =>
        names.get(`${row.scope}:${row.subjectId}`);
    const orphans = page.filter((row) => nameOf(row) === undefined);
    if (orphans.length)
        await prisma.driveLimitOverride
            .deleteMany({ where: { id: { in: orphans.map((row) => row.id) } } })
            .catch(() => undefined);
    const rows: OverrideView[] = [];
    for (const row of page) {
        const subjectName = nameOf(row);
        if (subjectName === undefined) continue;
        rows.push({
            id: row.id,
            scope: row.scope as limits.DriveLimitScope,
            subjectId: row.subjectId,
            subjectName,
            limits: limits.parseLayer(row.limits)
        });
    }
    return { rows, next: found.length > PAGE ? (page.at(-1)?.id ?? null) : null };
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

/** The override one subject already has, as the admin table shows it. */
export async function findOverride(
    scope: limits.DriveLimitScope,
    subjectId: string
): Promise<OverrideView | null> {
    const row = await prisma.driveLimitOverride.findUnique({
        where: { scope_subjectId: { scope, subjectId } },
        select: { id: true, scope: true, subjectId: true, limits: true }
    });
    if (!row) return null;
    const subjectName = (await subjectNames([row])).get(`${row.scope}:${row.subjectId}`);
    if (subjectName === undefined) return null;
    return { id: row.id, scope, subjectId, subjectName, limits: limits.parseLayer(row.limits) };
}

/**
 * Set a subject's override. `adding` is an add dialog's save, which never
 * replaces an override the subject already has.
 */
export async function saveOverride(
    input: limits.DriveLimitOverrideInput,
    options: { readonly adding?: boolean } = {}
): Promise<void> {
    const parsed = limits.driveLimitOverrideInputSchema.parse(input);
    if (!(await subjectExists(parsed.scope, parsed.subjectId)))
        throw new DriveLimitRefused("noSubject");
    const value = JSON.stringify(parsed.limits);
    const subject = { scope: parsed.scope, subjectId: parsed.subjectId };
    if (options.adding) {
        try {
            await prisma.driveLimitOverride.create({ data: { ...subject, limits: value } });
        } catch (caught) {
            if ((caught as { code?: string } | null)?.code === "P2002")
                throw new DriveLimitRefused("listed");
            throw caught;
        }
        return;
    }
    await prisma.driveLimitOverride.upsert({
        where: { scope_subjectId: subject },
        create: { ...subject, limits: value },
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
        return users.map((one) => ({
            id: one.id,
            name: one.name ? `${one.name} (${one.email})` : one.email
        }));
    }
    const where = q ? { name: contains } : {};
    const select = { id: true, name: true } as const;
    if (scope === "group")
        return prisma.group.findMany({ where, select, orderBy: { name: "asc" }, take });
    if (scope === "role")
        return prisma.role.findMany({ where, select, orderBy: { name: "asc" }, take });
    return prisma.organization.findMany({ where, select, orderBy: { name: "asc" }, take });
}
