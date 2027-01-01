"use server";

/**
 * Analytics, visitors: the people a site knows. Reading takes `view` on the site,
 * changing what is known about somebody takes `edit` - the same levels as the rest
 * of Analytics, resolved against the person asking on every call.
 */

import { z } from "zod";
import { recordAudit } from "@/lib/audit-service";
import { userHasManage, type SessionUser } from "@/lib/session";
import { getTranslations } from "@/lib/i18n/request";
import { PROP_STRING_MAX, PROPS_MAX } from "@polaris/core";
import { allows, siteAccess, type SiteAccess, type SiteLevel } from "../site-access";
import { requireAnalyticsReader } from "../reader";
import { visitorErrors, type VisitorError } from "@/lib/analytics-visitor-errors";
import { paidBy } from "@/lib/analytics-revenue/service";
import * as reads from "@/lib/analytics-visitor-reads";
import * as merges from "@/lib/analytics-visitor-merge";

const scopeSchema = z.object({
    scopeType: z.enum(["application", "polaris", "external"]),
    scopeId: z.string().max(64)
});

async function reach(
    input: unknown,
    needed: SiteLevel
): Promise<{ access: SiteAccess; user: SessionUser } | { error: string }> {
    const { user } = await requireAnalyticsReader();
    const words = await getTranslations("analytics");
    const scope = scopeSchema.safeParse(input);
    if (!scope.success) return { error: words("errors.notMeasured") };
    const access = await siteAccess(
        user.id,
        await userHasManage(user, "system.manage"),
        scope.data.scopeType,
        scope.data.scopeId
    );
    if (!access) return { error: words("errors.notYoursToSee") };
    if (!allows(access.level, needed)) return { error: words("errors.notYoursToChange") };
    return { access, user };
}

const listSchema = z.object({
    query: z.string().max(100).default(""),
    sort: z.enum(reads.VISITOR_SORTS).default("lastSeen"),
    cursor: z.string().max(200).nullable().default(null)
});

export async function listVisitorsAction(input: {
    scopeType: string;
    scopeId: string;
    query?: string;
    sort?: string;
    cursor?: string | null;
}): Promise<{ data?: reads.VisitorPage & { canEdit: boolean }; error?: string }> {
    const reached = await reach(input, "view");
    if ("error" in reached) return reached;
    const parsed = listSchema.safeParse(input);
    if (!parsed.success) return { error: (await getTranslations("analytics"))("visitors.failed") };
    return {
        data: {
            ...(await reads.listVisitors(reached.access.site.id, parsed.data)),
            canEdit: allows(reached.access.level, "edit")
        }
    };
}

export async function getVisitorAction(input: {
    scopeType: string;
    scopeId: string;
    visitorId: string;
}): Promise<{
    data?: reads.VisitorProfile;
    /** Null when they are not this reader's to see, or nobody could be named. */
    errors?: readonly VisitorError[] | null;
    error?: string;
    canEdit?: boolean;
    canExport?: boolean;
}> {
    const reached = await reach(input, "view");
    if ("error" in reached) return reached;
    const id = z.string().uuid().safeParse(input.visitorId);
    const words = await getTranslations("analytics");
    if (!id.success) return { error: words("visitors.missing") };
    const profile = await reads.readVisitor(reached.access.site.id, id.data);
    if (!profile) return { error: words("visitors.missing") };
    // The profile stands on its own: errors that cannot be read leave their card out.
    const errors = await visitorErrors(reached.user, reached.access.site, profile).catch(
        (caught: unknown) => {
            console.error("polaris: a visitor's errors could not be read:", caught);
            return null;
        }
    );
    // What a Stripe account says they paid is the truer figure, and is only for whoever
    // works on the site. Never added to the events: both can tell of one purchase.
    const paid = allows(reached.access.level, "edit")
        ? await paidBy(reached.access.site.id, profile.email)
        : [];
    return {
        data: paid.length > 0 ? { ...profile, spent: paid } : profile,
        errors,
        canEdit: allows(reached.access.level, "edit"),
        canExport: reached.access.canExport
    };
}

const editSchema = z.object({
    visitorId: z.string().uuid(),
    set: z
        .record(
            z.string().trim().min(1).max(60),
            z.union([z.string().max(PROP_STRING_MAX), z.number().finite(), z.boolean()])
        )
        .refine((traits) => Object.keys(traits).length <= PROPS_MAX),
    remove: z.array(z.string().max(60)).max(PROPS_MAX)
});

export async function editVisitorTraitsAction(input: {
    scopeType: string;
    scopeId: string;
    visitorId: string;
    set: Record<string, string | number | boolean>;
    remove: string[];
}): Promise<{ traits?: reads.VisitorProfile["traits"]; error?: string }> {
    const reached = await reach(input, "edit");
    if ("error" in reached) return reached;
    const words = await getTranslations("analytics");
    const parsed = editSchema.safeParse(input);
    if (!parsed.success) return { error: words("visitors.invalidTraits") };
    const traits = await reads.editVisitorTraits(
        reached.access.site.id,
        parsed.data.visitorId,
        parsed.data
    );
    if (!traits) return { error: words("visitors.missing") };
    await recordAudit({
        actorId: reached.user.id,
        action: "analytics.visitor.traits",
        targetType: "analytics",
        targetId: reached.access.site.id
    });
    return { traits };
}

const mergeSchema = z.object({
    keepId: z.string().uuid(),
    mergeIds: z.array(z.string().uuid()).min(1).max(merges.MERGE_MAX)
});

/** Unify visitors the reader knows are one person: `mergeIds` are folded into `keepId`. */
export async function mergeVisitorsAction(input: {
    scopeType: string;
    scopeId: string;
    keepId: string;
    mergeIds: string[];
}): Promise<{ merged?: number; error?: string }> {
    const reached = await reach(input, "edit");
    if ("error" in reached) return reached;
    const words = await getTranslations("analytics");
    const parsed = mergeSchema.safeParse(input);
    if (!parsed.success) return { error: words("visitors.mergeInvalid") };
    const result = await merges.mergeVisitors(
        reached.access.site.id,
        parsed.data.keepId,
        parsed.data.mergeIds,
        reached.user.id
    );
    if ("refused" in result) return { error: words(`visitors.mergeRefused.${result.refused}`) };
    await recordAudit({
        actorId: reached.user.id,
        action: "analytics.visitor.merge",
        targetType: "analytics",
        targetId: reached.access.site.id
    });
    return { merged: result.merged };
}

/** Undo one merge from the kept visitor's profile. */
export async function unmergeVisitorAction(input: {
    scopeType: string;
    scopeId: string;
    mergeId: string;
}): Promise<{ visitorId?: string; error?: string }> {
    const reached = await reach(input, "edit");
    if ("error" in reached) return reached;
    const words = await getTranslations("analytics");
    const id = z.string().uuid().safeParse(input.mergeId);
    if (!id.success) return { error: words("visitors.mergeInvalid") };
    const result = await merges.unmergeVisitors(reached.access.site.id, id.data);
    if ("refused" in result) return { error: words(`visitors.unmergeRefused.${result.refused}`) };
    await recordAudit({
        actorId: reached.user.id,
        action: "analytics.visitor.unmerge",
        targetType: "analytics",
        targetId: reached.access.site.id
    });
    return { visitorId: result.visitorId };
}

/** The merges into a visitor that can still be undone. */
export async function listMergesAction(input: {
    scopeType: string;
    scopeId: string;
    visitorId: string;
}): Promise<{ merges?: merges.MergeEntry[]; error?: string }> {
    const reached = await reach(input, "view");
    if ("error" in reached) return reached;
    const id = z.string().uuid().safeParse(input.visitorId);
    if (!id.success) return { error: (await getTranslations("analytics"))("visitors.missing") };
    return { merges: await merges.listMerges(reached.access.site.id, id.data) };
}
