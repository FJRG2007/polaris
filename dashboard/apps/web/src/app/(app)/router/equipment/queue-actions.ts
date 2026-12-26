"use server";

/**
 * What the Queues panel reads and changes on a RouterOS router. An administrator's
 * alone, like the rest of the Router app: a queue decides how fast a device or a
 * whole line may go. Every change is audited and answers in the reader's words.
 * A device's own cap is changed from the Clients actions, not here.
 */

import { z } from "zod";
import { requireAdmin } from "@/lib/session";
import { recordAudit } from "@/lib/audit-service";
import { getTranslations } from "@/lib/i18n/request";
import * as service from "@/lib/router/equipment/service";
import type { QueueRow } from "@/lib/router/equipment/queues";
import * as queues from "@/lib/router/equipment/queue-service";
import type { RouterApplyOutcome } from "@/lib/router/equipment/network-service";

type Failure = { error: string; code?: service.EquipmentRefusalCode };
type Result<T = object> = Failure | ({ error?: undefined } & T);

const idSchema = z.object({ id: z.string().uuid() });

async function failed(error: unknown): Promise<Failure> {
    const t = await getTranslations("router");
    if (error instanceof z.ZodError) return { error: t("equipment.errors.invalid") };
    try {
        const refusal = service.refusalFrom(error);
        return { error: t(`equipment.errors.${refusal.code}`), code: refusal.code };
    } catch {
        console.error("polaris: a queue action failed:", error);
        return { error: t("errors.generic") };
    }
}

async function audited(action: string, routerId: string, what: string): Promise<void> {
    const user = await requireAdmin();
    await recordAudit({
        actorId: user.id,
        action,
        targetType: "network-equipment",
        targetId: routerId,
        metadata: { queue: what }
    });
}

export async function readQueuesAction(input: unknown): Promise<Result<{ rows: QueueRow[] }>> {
    await requireAdmin();
    try {
        const { id } = idSchema.parse(input);
        return { rows: await queues.readQueueRows(id) };
    } catch (error) {
        return failed(error);
    }
}

export async function saveSmartQueueAction(
    input: unknown
): Promise<Result<{ outcome: RouterApplyOutcome }>> {
    await requireAdmin();
    try {
        const outcome = await queues.saveSmart(input);
        const { routerId, lines } = (input ?? {}) as { routerId?: string; lines?: unknown[] };
        await audited("router.equipment.queue.smart", routerId ?? "", String(lines?.length ?? 0));
        return { outcome };
    } catch (error) {
        return failed(error);
    }
}

export async function saveQueueAction(
    input: unknown
): Promise<Result<{ outcome: RouterApplyOutcome }>> {
    await requireAdmin();
    try {
        const outcome = await queues.saveCustom(input);
        const { routerId, name } = (input ?? {}) as { routerId?: string; name?: string };
        await audited("router.equipment.queue.save", routerId ?? "", name ?? "");
        return { outcome };
    } catch (error) {
        return failed(error);
    }
}

export async function removeQueueAction(
    input: unknown
): Promise<Result<{ outcome: RouterApplyOutcome }>> {
    await requireAdmin();
    try {
        const outcome = await queues.removeCustom(input);
        const { routerId, id } = (input ?? {}) as { routerId?: string; id?: string };
        await audited("router.equipment.queue.remove", routerId ?? "", id ?? "");
        return { outcome };
    } catch (error) {
        return failed(error);
    }
}
