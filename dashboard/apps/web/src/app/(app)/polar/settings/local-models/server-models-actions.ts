"use server";

/**
 * The models on one of the deployment's servers, from Polar's settings: what it has,
 * the model server (Ollama) on it, and every catalog model. Administrators
 * only, like the rest of a server's page.
 */

import * as core from "@polaris/core";
import { requirePermission } from "@/lib/session";
import { getTranslations } from "@/lib/i18n/request";
import * as serverModels from "@/lib/polar/server-models/service";
import { modelCatalogue } from "@/lib/polar/local-models/model-catalogue";

/** One server's models as the install rows read them, or null for an id that is not a server's. */
export async function serverModelsAction(
    serverId: unknown
): Promise<serverModels.ServerModelsView | null> {
    await requirePermission("system.manage");
    const parsed = core.serverIdSchema.safeParse(serverId);
    if (!parsed.success) return null;
    return serverModels.serverModelsView(parsed.data);
}

/** The newest model catalog, for the rows. */
export async function serverModelCatalogueAction(): Promise<core.ModelCatalogue> {
    await requirePermission("system.manage");
    return modelCatalogue();
}

/** One step on a server's models: turn the model server on or remove it, pull,
 *  pause, cancel or delete a model. */
export async function serverModelInstallAction(
    serverId: unknown,
    action: unknown
): Promise<{ error?: string }> {
    const user = await requirePermission("system.manage");
    const t = await getTranslations("polar");
    const parsedId = core.serverIdSchema.safeParse(serverId);
    const parsedAction = core.localInstallActionSchema.safeParse(action);
    if (!parsedId.success) return { error: t("computers.install.server.errors.gone") };
    if (!parsedAction.success) return { error: t("computers.install.invalid") };
    try {
        const refusal = await serverModels.serverModelAction(
            user.id,
            parsedId.data,
            parsedAction.data
        );
        return refusal ? { error: t(`computers.install.server.errors.${refusal}`) } : {};
    } catch (error) {
        console.error("polar: a step on a server's models failed:", error);
        return { error: t("computers.install.server.errors.unreachable") };
    }
}
