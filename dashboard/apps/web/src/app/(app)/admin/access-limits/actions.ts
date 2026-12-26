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
import { scopesOn, setScope } from "@polaris/auth";
import { SCOPE_SOURCES, type ScopeResource } from "@/lib/access-scopes/sources";
import {
    SCOPABLE_APP_IDS,
    SCOPE_PRINCIPAL_TYPES,
    scopeEntriesSchema,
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

export async function loadLimitsAction(principal: {
    type: ScopePrincipalType;
    id: string;
}): Promise<{ limits?: AppLimit[]; error?: string }> {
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
    return { limits };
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
    const where = { where: { id: principal.id }, select: { id: true } };
    const exists =
        principal.type === "user"
            ? await prisma.user.findUnique(where)
            : principal.type === "group"
              ? await prisma.group.findUnique(where)
              : await prisma.policy.findUnique(where);
    if (!exists) return { error: t("accessLimits.failed") };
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
