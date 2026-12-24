"use server";

/**
 * The Wi-Fi table's row actions that are not a change of the plan (those apply
 * through `applyNetworkPlanAction`, like every other edit). An administrator's
 * alone, like the rest of the Router app.
 */

import { z } from "zod";
import { requireAdmin } from "@/lib/session";
import { recordAudit } from "@/lib/audit-service";
import { getTranslations } from "@/lib/i18n/request";
import * as service from "@/lib/router/equipment/service";
import * as rows from "@/lib/router/equipment/wifi-row-service";

type Result<T = object> = { error: string } | ({ error?: undefined } & T);

async function failed(error: unknown): Promise<{ error: string }> {
    const t = await getTranslations("router");
    if (error instanceof z.ZodError) return { error: t("equipment.errors.invalid") };
    try {
        return { error: t(`equipment.errors.${service.refusalFrom(error).code}`) };
    } catch {
        console.error("polaris: a Wi-Fi row action failed:", error);
        return { error: t("errors.generic") };
    }
}

/** Sends everyone on one Wi-Fi network away; they rejoin by themselves. */
export async function disconnectWifiAction(input: unknown): Promise<Result<{ controllers: number }>> {
    const user = await requireAdmin();
    try {
        const controllers = await rows.disconnectWifiNetwork(input);
        const { routerId, networkId } = input as { routerId: string; networkId: string };
        await recordAudit({
            actorId: user.id,
            action: "router.wifi.disconnect",
            targetType: "network-equipment",
            targetId: routerId,
            metadata: { networkId }
        });
        return { controllers };
    } catch (error) {
        return failed(error);
    }
}

/** The networks the operator's own connection comes from, to warn before switching one off. */
export async function callerNetworksAction(routerId: unknown): Promise<Result<{ ids: string[] }>> {
    await requireAdmin();
    try {
        return { ids: await rows.networksOfCaller(z.string().uuid().parse(routerId)) };
    } catch (error) {
        return failed(error);
    }
}
