"use server";

/**
 * The Docker Hub mirror every server uses. The servers are the administrator's, so
 * nobody else sees or changes it.
 */

import { recordAudit } from "@/lib/audit-service";
import * as mirrors from "@/lib/registries/mirror";
import { getTranslations } from "@/lib/i18n/request";
import { requirePermission, requireUser } from "@/lib/session";
import { mirrorSchema, type MirrorView } from "@/lib/registries/mirror-form";

/** Null for somebody who does not manage the servers: there is nothing to show. */
export async function mirrorAction(): Promise<{ view: MirrorView | null }> {
    const user = await requireUser();
    return { view: user.isAdmin ? await mirrors.mirrorView() : null };
}

export async function chooseMirrorAction(
    address: string | null
): Promise<{ view?: MirrorView; error?: string }> {
    const user = await requirePermission("system.manage");
    const t = await getTranslations("deployRegistries");
    const parsed = mirrorSchema.nullable().safeParse(address);
    if (!parsed.success) return { error: t(`mirror.${parsed.error.issues[0]?.message ?? "invalid"}` as never) };
    try {
        await mirrors.chooseMirror(parsed.data);
        await recordAudit({
            actorId: user.id,
            action: "deploy.registry.mirror",
            targetType: "setting",
            targetId: "registry-mirror",
            metadata: { mirror: parsed.data }
        });
        return { view: await mirrors.mirrorView() };
    } catch (caught) {
        console.error("[registries] mirror", caught instanceof Error ? caught.message : caught);
        return { error: t("errors.saveFailed") };
    }
}

export async function retryMirrorAction(): Promise<{ view: MirrorView }> {
    await requirePermission("system.manage");
    await mirrors.retryMirror();
    return { view: await mirrors.mirrorView() };
}
