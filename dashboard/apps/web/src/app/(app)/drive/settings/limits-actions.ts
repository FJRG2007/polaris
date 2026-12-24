"use server";

/**
 * Drive limits from the settings page: the instance defaults and the
 * overrides, for administrators only, and the signed-in account's own limits
 * and usage for everyone. Every input is validated with the same schemas the
 * server resolves limits with.
 */

import { z } from "zod";
import * as limits from "@/lib/drive/limits";
import * as service from "@/lib/drive/limits-service";
import { requireAdmin, requirePermission } from "@/lib/session";

export interface MyDriveLimits {
    readonly limits: limits.DriveLimits;
    readonly usage: number;
}

/** The signed-in account's limits and how much of its storage it uses. */
export async function myDriveLimitsAction(): Promise<MyDriveLimits> {
    const user = await requirePermission("drive.read");
    const [{ limits: resolved }, usage] = await Promise.all([
        service.limitsForUser(user.id),
        service.usageFor(user.id)
    ]);
    return { limits: resolved, usage };
}

export async function saveDriveDefaultsAction(raw: unknown): Promise<{ error?: string }> {
    await requireAdmin();
    const parsed = limits.driveLimitLayerSchema.safeParse(raw);
    if (!parsed.success)
        return { error: parsed.error.issues[0]?.message ?? "limits.issues.number" };
    await service.saveInstanceDefaults(parsed.data);
    return {};
}

export async function listDriveOverridesAction(
    cursor: unknown,
    query?: unknown
): Promise<Awaited<ReturnType<typeof service.listOverrides>>> {
    await requireAdmin();
    const parsedCursor = z
        .string()
        .uuid()
        .nullable()
        .catch(null)
        .parse(cursor ?? null);
    const parsedQuery = z
        .string()
        .max(100)
        .catch("")
        .parse(query ?? "");
    return service.listOverrides(parsedCursor, parsedQuery);
}

export async function saveDriveOverrideAction(
    raw: unknown,
    adding?: unknown
): Promise<{ error?: string }> {
    await requireAdmin();
    const parsed = limits.driveLimitOverrideInputSchema.safeParse(raw);
    if (!parsed.success)
        return { error: parsed.error.issues[0]?.message ?? "limits.issues.number" };
    try {
        await service.saveOverride(parsed.data, { adding: adding === true });
    } catch (caught) {
        if (caught instanceof service.DriveLimitRefused)
            return {
                error:
                    caught.message === "listed" ? "limits.issues.listed" : "limits.issues.noSubject"
            };
        throw caught;
    }
    return {};
}

/** The override a subject already has, for an add dialog to refuse a repeat. */
export async function driveOverrideListedAction(
    scope: unknown,
    subjectId: unknown
): Promise<service.OverrideView | null> {
    await requireAdmin();
    const parsedScope = z.enum(limits.DRIVE_LIMIT_SCOPES).safeParse(scope);
    const parsedSubject = z.string().uuid().safeParse(subjectId);
    if (!parsedScope.success || !parsedSubject.success) return null;
    return service.findOverride(parsedScope.data, parsedSubject.data);
}

export async function deleteDriveOverrideAction(id: unknown): Promise<{ error?: string }> {
    await requireAdmin();
    const parsed = z.string().uuid().safeParse(id);
    if (!parsed.success) return { error: "limits.issues.noSubject" };
    await service.deleteOverride(parsed.data);
    return {};
}

export async function searchDriveSubjectsAction(
    scope: unknown,
    query: unknown
): Promise<{ id: string; name: string }[]> {
    await requireAdmin();
    const parsedScope = z.enum(limits.DRIVE_LIMIT_SCOPES).safeParse(scope);
    const parsedQuery = z
        .string()
        .max(100)
        .safeParse(query ?? "");
    if (!parsedScope.success || !parsedQuery.success) return [];
    return service.searchSubjects(parsedScope.data, parsedQuery.data);
}
