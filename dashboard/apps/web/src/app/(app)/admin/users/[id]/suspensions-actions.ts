"use server";

/**
 * Suspending an account from one app, for a while or until lifted, and lifting
 * it. The rest of the account keeps working.
 */

import { z } from "zod";
import { prisma } from "@polaris/db";
import { requireAdmin } from "@/lib/session";
import { activeSuspensions } from "@polaris/auth";
import { recordAudit } from "@/lib/audit-service";
import { getTranslations } from "@/lib/i18n/request";
import { suspensionPermissions } from "@polaris/core";
import { restrictionCatalog, type AppRestrictionWords } from "@/lib/limits/catalog";

export interface SuspensionRow {
    readonly id: string;
    readonly app: string;
    readonly scope: string;
    readonly reason: string;
    readonly until: string | null;
    readonly createdAt: string;
}

export interface SuspensionView {
    readonly apps: readonly AppRestrictionWords[];
    readonly active: readonly SuspensionRow[];
    /** Administrators are never suspended. */
    readonly admin: boolean;
}

/** A year: anything longer is "until lifted". */
const MAX_MINUTES = 525_600;

const suspendSchema = z.object({
    userId: z.string().uuid(),
    app: z.string().min(1).max(64),
    scope: z.string().max(32),
    /** 0 is until lifted. */
    minutes: z.number().int().min(0).max(MAX_MINUTES),
    reason: z.string().trim().max(500)
});

export async function loadSuspensionsAction(
    userId: string
): Promise<{ view?: SuspensionView; error?: string }> {
    await requireAdmin();
    const t = await getTranslations("admin");
    const id = z.string().uuid().safeParse(userId);
    const user = id.success
        ? await prisma.user.findUnique({ where: { id: id.data }, select: { isAdmin: true } })
        : null;
    if (!id.success || !user) return { error: t("accessLimits.failed") };
    const [catalog, active] = await Promise.all([restrictionCatalog(), activeSuspensions(id.data)]);
    return {
        view: {
            admin: user.isAdmin,
            apps: catalog.filter((entry) => entry.suspendable),
            active: active.map((row) => ({
                id: row.id,
                app: row.app,
                scope: row.scope,
                reason: row.reason,
                until: row.until?.toISOString() ?? null,
                createdAt: row.createdAt.toISOString()
            }))
        }
    };
}

export async function suspendFromAppAction(input: {
    userId: string;
    app: string;
    scope: string;
    minutes: number;
    reason: string;
}): Promise<{ error?: string }> {
    const admin = await requireAdmin();
    const t = await getTranslations("admin");
    const parsed = suspendSchema.safeParse(input);
    if (!parsed.success) return { error: t("accessLimits.failed") };
    const { userId, app, scope, minutes, reason } = parsed.data;
    const user = await prisma.user.findUnique({ where: { id: userId }, select: { isAdmin: true } });
    if (!user) return { error: t("accessLimits.failed") };
    if (user.isAdmin) return { error: t("appLimits.suspensions.noAdmins") };
    // The registry holds core's apps and those of the installed manifests read so far.
    await restrictionCatalog();
    const permissions = suspensionPermissions(app, scope);
    if (!permissions) return { error: t("accessLimits.failed") };
    const now = new Date();
    // One in force per app and scope: the new one replaces it.
    await prisma.$transaction([
        prisma.appSuspension.updateMany({
            where: { userId, app, scope, liftedAt: null },
            data: { liftedAt: now, liftedById: admin.id }
        }),
        prisma.appSuspension.create({
            data: {
                userId,
                app,
                scope,
                permissions: JSON.stringify(permissions),
                reason,
                until: minutes > 0 ? new Date(now.getTime() + minutes * 60_000) : null,
                createdById: admin.id
            }
        })
    ]);
    await recordAudit({
        actorId: admin.id,
        action: "access.app.suspend",
        targetType: "user",
        targetId: userId,
        metadata: { app, scope, minutes }
    });
    return {};
}

export async function liftSuspensionAction(input: {
    userId: string;
    id: string;
}): Promise<{ error?: string }> {
    const admin = await requireAdmin();
    const t = await getTranslations("admin");
    const parsed = z.object({ userId: z.string().uuid(), id: z.string().uuid() }).safeParse(input);
    if (!parsed.success) return { error: t("accessLimits.failed") };
    const { userId, id } = parsed.data;
    const lifted = await prisma.appSuspension.updateMany({
        where: { id, userId, liftedAt: null },
        data: { liftedAt: new Date(), liftedById: admin.id }
    });
    if (lifted.count > 0)
        await recordAudit({
            actorId: admin.id,
            action: "access.app.lift",
            targetType: "user",
            targetId: userId
        });
    return {};
}
