"use server";

/**
 * Keeping and moving what a database holds, from the list of databases.
 *
 * Backups belong to whoever runs the instance, like the Backups app itself, so
 * those ask for an administrator. Moving data asks for the right to change
 * deployments, and for each end again: a saved connection has to be this
 * account's own, and a database Polaris runs has to be one it may change.
 */

import { z } from "zod";
import { prisma } from "@polaris/db";
import { recordAudit } from "@/lib/audit-service";
import { revalidatePath } from "next/cache";
import { dataText } from "@/lib/data/words";
import { guardData } from "@/lib/data/action-guard";
import { DataRequestError } from "@/lib/data/driver";
import { getTranslations } from "@/lib/i18n/request";
import * as transfers from "@/lib/database-ops/transfer";
import { managedTargetOf } from "@/lib/data/connections";
import { DatabaseOperationError } from "@/lib/database-ops/ops";
import { requireAdmin, requirePermission } from "@/lib/session";
import { managedProjectWhere } from "@/lib/deploy-project-access";
import { protectResource, setResourcePlan } from "@/lib/backups/manage";
import { targetSelector, type ProtectTarget } from "@/lib/backups/schemas";
import { ensureDefaultDestinations, runBackup } from "@/lib/backups/service";

/** An id from the list: a saved connection, one Polaris runs, or its own. */
const rowId = z.union([
    z.literal("polaris"),
    z.string().uuid(),
    z.string().regex(/^managed:[0-9a-f-]{36}$/i)
]);

const backupSchema = z.object({ id: rowId, planId: z.string().uuid().nullable() });

const transferSchema = z.object({
    fromId: rowId,
    to: z.union([
        z.object({ connectionId: rowId }).strict(),
        z
            .object({
                environmentId: z.string().uuid(),
                name: z.string().trim().min(1).max(63)
            })
            .strict()
    ]),
    /** Replacing what is there is said yes to, never assumed. */
    confirm: z.literal(true)
});

const placesSchema = z.object({
    query: z.string().trim().max(100).default(""),
    cursor: z.string().uuid().nullish(),
    ids: z.array(z.string().uuid()).max(50).optional()
});

const spoken = (caught: unknown) => caught instanceof DatabaseOperationError;

/** What Backups calls the database behind a row, when this account may open it. */
async function targetOf(userId: string, id: string): Promise<ProtectTarget> {
    if (id === "polaris") return { kind: "polaris-database" };
    const databaseId = await managedTargetOf(userId, id);
    if (databaseId) return { kind: "managed-database", databaseId };
    const row = await prisma.dataConnection.findFirst({
        where: { id, ownerId: userId },
        select: { id: true }
    });
    if (!row) throw new DataRequestError("That connection is not there any more.");
    return { kind: "external-database", connectionId: row.id };
}

async function protectedRow(ownerId: string, target: ProtectTarget) {
    return prisma.protectedResource.findUnique({
        where: { ownerId_selector: { ownerId, selector: targetSelector(target) } },
        select: { id: true, planId: true, lastBackupAt: true, lastStatus: true }
    });
}

export interface DatabaseBackups {
    /** Null until it is backed up for the first time. */
    readonly resourceId: string | null;
    readonly planId: string | null;
    readonly lastBackupAt: string | null;
    readonly lastStatus: string | null;
    readonly plans: { id: string; name: string }[];
}

/** How a database is backed up now, and the plans it could follow. */
export async function databaseBackupsAction(
    id: string
): Promise<{ backups?: DatabaseBackups; error?: string }> {
    const user = await requireAdmin();
    const parsed = rowId.safeParse(id);
    const result = await guardData(async () => {
        if (!parsed.success) throw new DataRequestError("That connection is not there any more.");
        const target = await targetOf(user.id, parsed.data);
        const [row, plans] = await Promise.all([
            protectedRow(user.id, target),
            prisma.backupPlan.findMany({
                where: { ownerId: user.id },
                select: { id: true, name: true },
                orderBy: { name: "asc" },
                take: 200
            })
        ]);
        return {
            resourceId: row?.id ?? null,
            planId: row?.planId ?? null,
            lastBackupAt: row?.lastBackupAt?.toISOString() ?? null,
            lastStatus: row?.lastStatus ?? null,
            plans
        };
    });
    return result.error ? { error: result.error } : { backups: result.value };
}

/** Back a database up on a plan, or only by hand (`planId: null`). */
export async function scheduleDatabaseBackupsAction(
    input: unknown
): Promise<{ resourceId?: string; error?: string }> {
    const user = await requireAdmin();
    const parsed = backupSchema.safeParse(input);
    const result = await guardData(async () => {
        if (!parsed.success) throw new DataRequestError("That connection is not there any more.");
        const { id, planId } = parsed.data;
        if (planId) {
            const plan = await prisma.backupPlan.findFirst({
                where: { id: planId, ownerId: user.id },
                select: { id: true }
            });
            if (!plan) throw new DataRequestError("That plan does not exist");
        }
        const target = await targetOf(user.id, id);
        await ensureDefaultDestinations(user.id);
        const existing = await protectedRow(user.id, target);
        if (existing) await setResourcePlan(user.id, existing.id, planId);
        const row = existing ?? (await protectResource(user.id, { target, planId }));
        await recordAudit({
            actorId: user.id,
            action: "backup.protect",
            targetType: "backup",
            targetId: row.id
        });
        revalidatePath("/apps/backups");
        return row.id;
    });
    return result.error ? { error: result.error } : { resourceId: result.value };
}

/** Start a backup now. It runs on, followed in Backups, which also says if it
 *  fails; what comes back here is where to follow it. */
export async function backUpDatabaseAction(
    id: string
): Promise<{ resourceId?: string; error?: string }> {
    const user = await requireAdmin();
    const parsed = rowId.safeParse(id);
    const result = await guardData(async () => {
        if (!parsed.success) throw new DataRequestError("That connection is not there any more.");
        const target = await targetOf(user.id, parsed.data);
        await ensureDefaultDestinations(user.id);
        const row =
            (await protectedRow(user.id, target)) ?? (await protectResource(user.id, { target }));
        void runBackup(row.id, { trigger: "manual", actorUserId: user.id }).catch(
            (error: unknown) => console.error("databases: a backup started here failed:", error)
        );
        revalidatePath("/apps/backups");
        return row.id;
    });
    return result.error ? { error: result.error } : { resourceId: result.value };
}

/** Where a new database could go: the environments this account may add one to,
 *  a page at a time. */
export async function transferPlacesAction(
    input: unknown
): Promise<{ items: { id: string; name: string }[]; next: string | null } | { error: string }> {
    const user = await requirePermission("deploy.manage");
    const parsed = placesSchema.safeParse(input);
    if (!parsed.success) return { items: [], next: null };
    const { query, cursor, ids } = parsed.data;
    const limit = 50;
    const rows = await prisma.environment.findMany({
        where: {
            project: await managedProjectWhere(user.id),
            pullRequest: null,
            ...(ids ? { id: { in: ids } } : {}),
            ...(query
                ? {
                      OR: [
                          { name: { contains: query, mode: "insensitive" as const } },
                          { project: { name: { contains: query, mode: "insensitive" as const } } }
                      ]
                  }
                : {})
        },
        select: { id: true, name: true, project: { select: { name: true } } },
        orderBy: [{ project: { name: "asc" } }, { name: "asc" }, { id: "asc" }],
        ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
        take: limit + 1
    });
    const page = rows.slice(0, limit);
    return {
        items: page.map((row) => ({ id: row.id, name: `${row.project.name} / ${row.name}` })),
        next: rows.length > limit ? (page.at(-1)?.id ?? null) : null
    };
}

/** Start copying one database's data into another. */
export async function startTransferAction(
    input: unknown
): Promise<{ id?: string; error?: string }> {
    const user = await requirePermission("deploy.manage");
    const parsed = transferSchema.safeParse(input);
    if (!parsed.success) {
        const t = await getTranslations("databases");
        return { error: t("transfer.incomplete") };
    }
    const result = await guardData(async () => {
        const { fromId, to } = parsed.data;
        const started = await transfers.startTransfer(user.id, fromId, to);
        await recordAudit({
            actorId: user.id,
            action: "deploy.db.transfer",
            targetType: "database",
            targetId: started.id,
            metadata: {
                from: fromId,
                to: "connectionId" in to ? to.connectionId : `new in ${to.environmentId}`
            }
        });
        return started.id;
    }, spoken);
    return result.error ? { error: result.error } : { id: result.value };
}

/** This account's latest moves of data, each with how it is going. */
export async function listTransfersAction(): Promise<{ transfers: transfers.TransferView[] }> {
    const user = await requirePermission("deploy.manage");
    const t = await getTranslations("databases");
    const rows = await transfers.listTransfers(user.id);
    return {
        transfers: rows.map((row) => ({
            ...row,
            error: row.error ? dataText(t, row.error) : null
        }))
    };
}
