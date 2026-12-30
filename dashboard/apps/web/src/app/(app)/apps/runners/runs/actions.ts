"use server";

import { z } from "zod";
import { requirePermission } from "@/lib/session";
import { rerunFailedJobs } from "@/lib/runners/rerun";
import { getTranslations } from "@/lib/i18n/request";

export async function rerunFailedAction(input: unknown): Promise<{ error?: string }> {
    const user = await requirePermission("system.manage");
    const t = await getTranslations("runnerBackends");
    const id = z.string().uuid().safeParse(input);
    const result = id.success ? await rerunFailedJobs(user.id, id.data) : "unknown";
    return result === "started" ? {} : { error: t(`rerun.${result}`) };
}
