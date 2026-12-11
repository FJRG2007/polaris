"use server";

/**
 * What the network equipment screen asks for and changes. An administrator's
 * alone, like the rest of the Router app: the router decides what every device
 * on the network can reach.
 */

import { z } from "zod";
import { requireAdmin } from "@/lib/session";
import { recordAudit } from "@/lib/audit-service";
import { getTranslations } from "@/lib/i18n/request";
import * as service from "@/lib/router/equipment/service";
import type { EquipmentSummary } from "@/lib/router/equipment/schema";

type Result<T = object> = { error: string } | ({ error?: undefined } & T);

const idSchema = z.object({ id: z.string().uuid() });

async function failed(error: unknown): Promise<{ error: string }> {
    const t = await getTranslations("router");
    if (error instanceof z.ZodError) return { error: t("equipment.errors.invalid") };
    try {
        const refusal = service.refusalFrom(error);
        return { error: t(`equipment.errors.${refusal.code}`) };
    } catch {
        console.error("polaris: a network equipment action failed:", error);
        return { error: t("errors.generic") };
    }
}

export async function listEquipmentAction(): Promise<Result<{ items: EquipmentSummary[] }>> {
    await requireAdmin();
    try {
        return { items: await service.listEquipment() };
    } catch (error) {
        return failed(error);
    }
}

export async function probeEquipmentAction(
    input: unknown
): Promise<Result<{ fingerprint: string; port: number }>> {
    await requireAdmin();
    try {
        return await service.probeCertificate(input);
    } catch (error) {
        return failed(error);
    }
}

export async function addEquipmentAction(
    input: unknown
): Promise<Result<{ item: EquipmentSummary }>> {
    const user = await requireAdmin();
    try {
        const item = await service.addEquipment(input);
        await recordAudit({
            actorId: user.id,
            action: "router.equipment.add",
            targetType: "network-equipment",
            targetId: item.id
        });
        return { item };
    } catch (error) {
        return failed(error);
    }
}

export async function removeEquipmentAction(input: unknown): Promise<Result> {
    const user = await requireAdmin();
    try {
        const { id } = idSchema.parse(input);
        await service.removeEquipment(id);
        await recordAudit({
            actorId: user.id,
            action: "router.equipment.remove",
            targetType: "network-equipment",
            targetId: id
        });
        return {};
    } catch (error) {
        return failed(error);
    }
}

export async function readEquipmentAction(
    input: unknown
): Promise<Result<{ reading: service.EquipmentReading; message: string | null }>> {
    await requireAdmin();
    try {
        const { id } = idSchema.parse(input);
        const reading = await service.readEquipment(id);
        const t = await getTranslations("router");
        return { reading, message: reading.ok ? null : t(`equipment.errors.${reading.code}`) };
    } catch (error) {
        return failed(error);
    }
}
