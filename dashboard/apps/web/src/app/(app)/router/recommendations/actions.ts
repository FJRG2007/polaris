"use server";

/**
 * What the router's recommendations ask for and change. An administrator's
 * alone, like the rest of the Router app.
 */

import { z } from "zod";
import { requireAdmin } from "@/lib/session";
import { recordAudit } from "@/lib/audit-service";
import { getTranslations } from "@/lib/i18n/request";
import { refusalFrom } from "@/lib/router/equipment/service";
import * as service from "@/lib/router/recommendations/service";

type Result<T = object> = { error: string } | ({ error?: undefined } & T);
type Listed = { routers: service.RouterRecommendations[] };

async function failed(error: unknown): Promise<{ error: string }> {
    const t = await getTranslations("router");
    if (error instanceof z.ZodError) return { error: t("equipment.errors.invalid") };
    try {
        return { error: t(`equipment.errors.${refusalFrom(error).code}`) };
    } catch {
        console.error("polaris: a router recommendation action failed:", error);
        return { error: t("errors.generic") };
    }
}

export async function listRecommendationsAction(): Promise<Result<Listed>> {
    await requireAdmin();
    try {
        return { routers: await service.listRecommendations() };
    } catch (error) {
        return failed(error);
    }
}

export async function rescanAction(input: unknown): Promise<Result<Listed>> {
    await requireAdmin();
    try {
        const { routerId } = z.object({ routerId: z.string().uuid() }).parse(input);
        await service.rescan(routerId);
        return { routers: await service.listRecommendations() };
    } catch (error) {
        return failed(error);
    }
}

export async function dismissRecommendationAction(input: unknown): Promise<Result> {
    await requireAdmin();
    try {
        await service.dismiss(input);
        return {};
    } catch (error) {
        return failed(error);
    }
}

export async function fixRecommendationAction(input: unknown): Promise<Result<Listed>> {
    const user = await requireAdmin();
    try {
        const { routerId, code } = service.fixSchema.parse(input);
        await service.applyFix({ routerId, code });
        await recordAudit({
            actorId: user.id,
            action: `router.equipment.recommendation.${code}`,
            targetType: "network-equipment",
            targetId: routerId
        });
        return { routers: await service.listRecommendations() };
    } catch (error) {
        return failed(error);
    }
}
