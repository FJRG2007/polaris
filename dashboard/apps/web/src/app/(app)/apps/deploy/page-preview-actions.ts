"use server";

/** Whether the servers take a picture of each deployed site. The servers are the
 *  administrator's, so nobody else changes it. */

import { z } from "zod";
import { recordAudit } from "@/lib/audit-service";
import { requirePermission } from "@/lib/session";
import { getTranslations } from "@/lib/i18n/request";
import { setPagePreviews } from "@/lib/deploy/page-previews";

export async function setPagePreviewsAction(on: boolean): Promise<{ error?: string }> {
    const user = await requirePermission("system.manage");
    const parsed = z.boolean().safeParse(on);
    const t = await getTranslations("deploySafety");
    if (!parsed.success) return { error: t("previews.failed") };
    try {
        await setPagePreviews(parsed.data);
        await recordAudit({
            actorId: user.id,
            action: "deploy.page-previews",
            targetType: "setting",
            targetId: "page-previews",
            metadata: { on: parsed.data }
        });
        return {};
    } catch (caught) {
        console.error("polaris: page previews:", caught instanceof Error ? caught.message : caught);
        return { error: t("previews.failed") };
    }
}
