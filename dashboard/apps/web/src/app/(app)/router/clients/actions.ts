"use server";

/**
 * What the Clients screen changes about a device. An administrator's alone, like
 * the rest of the Router app: a block or a cap decides what a device on the
 * network can reach. Every change is audited and answers in the reader's words.
 */

import { z } from "zod";
import { requireAdmin } from "@/lib/session";
import { recordAudit } from "@/lib/audit-service";
import { getTranslations } from "@/lib/i18n/request";
import * as service from "@/lib/router/equipment/service";
import * as apply from "@/lib/router/equipment/clients/apply";
import * as clients from "@/lib/router/equipment/clients/service";

type Result = { error: string } | { error?: undefined; outcome: apply.ChangeOutcome };

async function failed(error: unknown): Promise<{ error: string }> {
    const t = await getTranslations("router");
    if (error instanceof z.ZodError) return { error: t("equipment.errors.invalid") };
    try {
        const refusal = service.refusalFrom(error);
        return { error: t(`equipment.errors.${refusal.code}`) };
    } catch {
        console.error("polaris: a device change failed:", error);
        return { error: t("errors.generic") };
    }
}

async function audited(action: string, routerId: string, mac: string): Promise<void> {
    const user = await requireAdmin();
    await recordAudit({
        actorId: user.id,
        action,
        targetType: "network-equipment",
        targetId: routerId,
        metadata: { mac }
    });
}

/** Gives a device a name Polaris shows everywhere; empty takes it back. */
export async function renameClientAction(input: unknown): Promise<Result> {
    await requireAdmin();
    try {
        const parsed = clients.renameSchema.parse(input);
        await clients.renameClient(parsed);
        await audited("router.equipment.client.rename", parsed.routerId, parsed.mac);
        return { outcome: "applied" };
    } catch (error) {
        return failed(error);
    }
}

export async function blockClientAction(input: unknown): Promise<Result> {
    await requireAdmin();
    try {
        const parsed = apply.blockSchema.parse(input);
        const outcome = await apply.setBlocked(parsed);
        await audited(
            parsed.blocked ? "router.equipment.client.block" : "router.equipment.client.unblock",
            parsed.routerId,
            parsed.mac
        );
        return { outcome };
    } catch (error) {
        return failed(error);
    }
}

export async function limitClientAction(input: unknown): Promise<Result> {
    await requireAdmin();
    try {
        const parsed = apply.limitInputSchema.parse(input);
        const outcome = await apply.setLimit(parsed);
        await audited("router.equipment.client.limit", parsed.routerId, parsed.mac);
        return { outcome };
    } catch (error) {
        return failed(error);
    }
}

export async function fixedClientAction(input: unknown): Promise<Result> {
    await requireAdmin();
    try {
        const parsed = apply.fixedSchema.parse(input);
        const outcome = await apply.setFixed(parsed);
        await audited("router.equipment.client.fixed", parsed.routerId, parsed.mac);
        return { outcome };
    } catch (error) {
        return failed(error);
    }
}
