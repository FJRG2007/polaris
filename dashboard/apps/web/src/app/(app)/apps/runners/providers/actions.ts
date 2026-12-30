"use server";

/** Setting up CI accounts and groups. Everything is held to the signed-in owner
 *  by the store, whatever the form said. */

import { z } from "zod";
import { revalidatePath } from "next/cache";
import { requirePermission } from "@/lib/session";
import type { RunnerComputeSize } from "@/lib/app-extensions/types";
import { getTranslations } from "@/lib/i18n/request";
import { CI_MINUTES_MOST, ciGroupInputSchema } from "@polaris/core";
import { cloudOptions, listCiGroups, removeCiBackend, removeCiGroup, saveCiBackend, saveCiGroup, setPoolGroup } from "@/lib/runners/backends/store";

const PATH = "/apps/runners/providers";
const id = z.string().uuid();

const backendSchema = z.object({
    connectionId: id,
    config: z.record(z.string(), z.string().max(200)),
    monthlyMinutes: z.number().int().positive().max(CI_MINUTES_MOST).nullable()
});

export async function saveBackendAction(input: unknown): Promise<{ error?: string }> {
    const user = await requirePermission("system.manage");
    const t = await getTranslations("runnerBackends");
    const parsed = backendSchema.safeParse(input);
    if (!parsed.success) return { error: t("errors.invalid") };
    const result = await saveCiBackend(user.id, parsed.data);
    revalidatePath(PATH);
    if (result.ready) return {};
    if (result.error === "invalid" || result.error === "unknown") return { error: t("errors.invalid") };
    if (result.error === "repo") return { error: t("errors.repo") };
    if (result.error === "taken") return { error: t("errors.taken") };
    return { error: t("errors.provider", { reason: result.error ?? "" }) };
}

const regionSchema = z.string().min(1).max(100).nullable();

/** The regions of a cloud account, or the sizes of one of them. */
export async function cloudOptionsAction(
    accountId: unknown,
    region: unknown
): Promise<{ error?: string; regions?: readonly { id: string; label: string }[]; sizes?: readonly RunnerComputeSize[] }> {
    const user = await requirePermission("system.manage");
    const t = await getTranslations("runnerBackends");
    const parsedId = id.safeParse(accountId);
    const parsedRegion = regionSchema.safeParse(region);
    if (!parsedId.success || !parsedRegion.success) return { error: t("errors.invalid") };
    try {
        return await cloudOptions(user.id, parsedId.data, parsedRegion.data);
    } catch (caught) {
        return { error: t("errors.provider", { reason: caught instanceof Error ? caught.message : "" }) };
    }
}

export async function removeBackendAction(backendId: unknown): Promise<{ error?: string }> {
    const user = await requirePermission("system.manage");
    const parsed = id.safeParse(backendId);
    if (!parsed.success || !(await removeCiBackend(user.id, parsed.data))) {
        return { error: (await getTranslations("runnerBackends"))("errors.notRemoved") };
    }
    revalidatePath(PATH);
    return {};
}

export async function saveGroupAction(groupId: unknown, input: unknown, poolIds: unknown): Promise<{ error?: string }> {
    const user = await requirePermission("system.manage");
    const t = await getTranslations("runnerBackends");
    const parsedId = id.nullable().safeParse(groupId);
    const parsed = ciGroupInputSchema.safeParse(input);
    const pools = z.array(id).max(100).safeParse(poolIds);
    if (!parsedId.success || !parsed.success || !pools.success) return { error: t("errors.invalid") };
    const saved = await saveCiGroup(user.id, parsedId.data, parsed.data);
    if (!saved) return { error: t("errors.groupRefused") };
    const before = (await listCiGroups(user.id)).find((group) => group.id === saved)?.poolIds ?? [];
    for (const poolId of before.filter((entry) => !pools.data.includes(entry))) {
        await setPoolGroup(user.id, poolId, null);
    }
    for (const poolId of pools.data) await setPoolGroup(user.id, poolId, saved);
    revalidatePath(PATH);
    return {};
}

export async function removeGroupAction(groupId: unknown): Promise<{ error?: string }> {
    const user = await requirePermission("system.manage");
    const parsed = id.safeParse(groupId);
    if (!parsed.success || !(await removeCiGroup(user.id, parsed.data))) {
        return { error: (await getTranslations("runnerBackends"))("errors.gone") };
    }
    revalidatePath(PATH);
    return {};
}
