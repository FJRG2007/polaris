"use server";

/**
 * What the Router landing reads: one card per piece of equipment, built from the
 * device's live state and the plans Polaris keeps for it. Read-only, and an
 * administrator's alone like the rest of the Router app.
 */

import { z } from "zod";
import { requireAdmin } from "@/lib/session";
import { getTranslations } from "@/lib/i18n/request";
import * as service from "@/lib/router/equipment/service";
import * as networks from "@/lib/router/equipment/network-service";
import { readClients } from "@/lib/router/equipment/clients/service";
import { SCREEN_DEADLINE_MS, within } from "@/lib/router/equipment/deadline";
import { clientsByNetwork, controllerCard, routerCard, type EquipmentCard } from "@/lib/router/overview";

type Result = { error: string } | { error?: undefined; card: EquipmentCard };

const idSchema = z.object({ id: z.string().uuid() });

export async function readCardAction(input: unknown): Promise<Result> {
    await requireAdmin();
    const t = await getTranslations("router");
    try {
        const { id } = idSchema.parse(input);
        const reading = await service.readEquipmentInTime(id);
        if (!reading.ok) return { error: t(`equipment.errors.${reading.code}`) };
        if (reading.reading.kind === "unifi")
            return { card: controllerCard(reading.reading.status) };
        // What the router's plans and device list add is optional: a card that cannot
        // say how many devices a network has still says everything else.
        const [plan, wan, held] = await Promise.all([
            within(networks.readNetworkPlan(id).catch(() => null), SCREEN_DEADLINE_MS, null),
            within(networks.readWanPlan(id).catch(() => null), SCREEN_DEADLINE_MS, null),
            within(readClients(id).catch(() => null), SCREEN_DEADLINE_MS, null)
        ]);
        return {
            card: routerCard({
                status: reading.reading.status,
                networks: plan?.plan ?? null,
                wan,
                counts: held ? clientsByNetwork(held.clients) : null,
                wifiStuck: plan?.wifiStuck
            })
        };
    } catch (error) {
        if (!(error instanceof z.ZodError)) {
            try {
                return { error: t(`equipment.errors.${service.refusalFrom(error).code}`) };
            } catch {
                console.error("polaris: the router overview could not be read:", error);
            }
        }
        return { error: t("errors.generic") };
    }
}
