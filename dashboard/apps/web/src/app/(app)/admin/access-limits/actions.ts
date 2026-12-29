"use server";

/**
 * Reading and writing what a person, a group or a policy is limited to. The
 * same administrator gate as the rest of their access.
 */

import { z } from "zod";
import { prisma } from "@polaris/db";
import { requireAdmin } from "@/lib/session";
import { recordAudit } from "@/lib/audit-service";
import { getTranslations } from "@/lib/i18n/request";
import { limitUsage } from "@/lib/limits/usage";
import { restrictionCatalog } from "@/lib/limits/catalog";
import { quotasOn, scopesOn, setQuota, setScope } from "@polaris/auth";
import { SCOPE_SOURCES, type ScopeResource } from "@/lib/access-scopes/sources";
import {
    limitDefinition,
    MAX_QUOTA,
    SCOPABLE_APP_IDS,
    SCOPE_PRINCIPAL_TYPES,
    scopeEntriesSchema,
    type LimitKind,
    type ScopableApp,
    type ScopePrincipalType
} from "@polaris/core";

const principalSchema = z.object({
    type: z.enum(SCOPE_PRINCIPAL_TYPES),
    id: z.string().uuid()
});

const appSchema = z.enum(SCOPABLE_APP_IDS as [ScopableApp, ...ScopableApp[]]);

export interface AppLimit {
    readonly app: ScopableApp;
    /** Null where the app is not limited. */
    readonly entries: { id: string; label: string | null; features: string[] }[] | null;
}

/** One quota an app declares, with what is set on this principal. */
export interface AppQuota {
    readonly app: string;
    readonly appName: string;
    readonly id: string;
    readonly kind: LimitKind;
    readonly label: string;
    readonly hint: string | null;
    /** Null where nothing is set here. */
    readonly amount: number | null;
    /** How many the account holds now; null for a group or a policy, and for a
     *  count the app keeps to itself. */
    readonly used: number | null;
}

export async function loadLimitsAction(principal: {
    type: ScopePrincipalType;
    id: string;
}): Promise<{ limits?: AppLimit[]; quotas?: AppQuota[]; error?: string }> {
    await requireAdmin();
    const parsed = principalSchema.safeParse(principal);
    if (!parsed.success) return { error: (await getTranslations("admin"))("accessLimits.failed") };
    const written = await scopesOn(parsed.data.type, parsed.data.id);
    const limits = await Promise.all(
        SCOPABLE_APP_IDS.map(async (app): Promise<AppLimit> => {
            const entries = written.get(app);
            if (!entries) return { app, entries: null };
            const names = new Map(
                (await SCOPE_SOURCES[app].labels(entries.map((entry) => entry.id))).map(
                    (resource) => [resource.id, resource.label]
                )
            );
            return {
                app,
                entries: entries.map((entry) => ({
                    ...entry,
                    label: names.get(entry.id) ?? null
                }))
            };
        })
    );
    const [catalog, set, used] = await Promise.all([
        restrictionCatalog(),
        quotasOn(parsed.data.type, parsed.data.id),
        parsed.data.type === "user"
            ? limitUsage(parsed.data.id)
            : Promise.resolve(new Map<string, number>())
    ]);
    const quotas = catalog.flatMap((entry) =>
        entry.limits.map((limit) => ({
            ...limit,
            app: entry.app,
            appName: entry.name,
            amount: set.get(limit.id) ?? null,
            used: used.get(limit.id) ?? null
        }))
    );
    return { limits, quotas };
}

/** Set or lift (`null`) one quota on a person, a group or a policy. */
export async function saveQuotaAction(input: {
    principal: { type: ScopePrincipalType; id: string };
    limitId: string;
    amount: number | null;
}): Promise<{ error?: string }> {
    const admin = await requireAdmin();
    const t = await getTranslations("admin");
    const parsed = z
        .object({
            principal: principalSchema,
            limitId: z.string().max(96),
            amount: z.number().int().min(0).max(MAX_QUOTA).nullable()
        })
        .safeParse(input);
    if (!parsed.success) return { error: t("accessLimits.failed") };
    const { principal, limitId, amount } = parsed.data;
    // The registry holds core's limits and those of the apps read so far.
    await restrictionCatalog();
    if (!limitDefinition(limitId) || !(await principalExists(principal)))
        return { error: t("accessLimits.failed") };
    await setQuota({
        principalType: principal.type,
        principalId: principal.id,
        limitId,
        amount,
        updatedById: admin.id
    });
    await recordAudit({
        actorId: admin.id,
        action: amount === null ? "access.limit.lift" : "access.limit.set",
        targetType: principal.type,
        targetId: principal.id,
        metadata: { limit: limitId, amount }
    });
    return {};
}

async function principalExists(principal: {
    type: ScopePrincipalType;
    id: string;
}): Promise<boolean> {
    const where = { where: { id: principal.id }, select: { id: true } };
    const row =
        principal.type === "user"
            ? await prisma.user.findUnique(where)
            : principal.type === "group"
              ? await prisma.group.findUnique(where)
              : await prisma.policy.findUnique(where);
    return row !== null;
}

export async function searchLimitResourcesAction(
    app: string,
    query: string
): Promise<ScopeResource[]> {
    await requireAdmin();
    const parsed = z
        .object({ app: appSchema, query: z.string().trim().max(120) })
        .safeParse({ app, query });
    return parsed.success ? SCOPE_SOURCES[parsed.data.app].search(parsed.data.query) : [];
}

export async function saveLimitAction(input: {
    principal: { type: ScopePrincipalType; id: string };
    app: string;
    entries: { id: string; features: string[] }[] | null;
}): Promise<{ error?: string }> {
    const admin = await requireAdmin();
    const t = await getTranslations("admin");
    const parsed = z
        .object({
            principal: principalSchema,
            app: appSchema,
            entries: scopeEntriesSchema.nullable()
        })
        .safeParse(input);
    if (!parsed.success) return { error: t("accessLimits.failed") };
    const { principal, app, entries } = parsed.data;
    if (!(await principalExists(principal))) return { error: t("accessLimits.failed") };
    await setScope({
        principalType: principal.type,
        principalId: principal.id,
        app,
        entries,
        updatedById: admin.id
    });
    await recordAudit({
        actorId: admin.id,
        action: entries === null ? "access.limit.lift" : "access.limit.set",
        targetType: principal.type,
        targetId: principal.id,
        metadata: { app, resources: entries?.length ?? 0 }
    });
    return {};
}
