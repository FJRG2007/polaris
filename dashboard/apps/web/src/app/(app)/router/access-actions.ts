"use server";

/**
 * Who a network lets in and timed access, from the Router app. An administrator's
 * alone, like the rest of it: these decide what a device can reach. Every change is
 * audited and answers in the reader's words.
 */

import { z } from "zod";
import { requireAdmin } from "@/lib/session";
import { recordAudit } from "@/lib/audit-service";
import { clientIp } from "@/lib/request-context";
import { getTranslations } from "@/lib/i18n/request";
import * as service from "@/lib/router/equipment/service";
import * as access from "@/lib/router/equipment/access/service";
import * as shapes from "@/lib/router/equipment/access/shapes";
import type { ChangeOutcome } from "@/lib/router/equipment/clients/apply";

type Failure = { error: string; code?: service.EquipmentRefusalCode };
type Done = Failure | { error?: undefined; code?: undefined; outcome: ChangeOutcome };

async function failed(error: unknown): Promise<Failure> {
    const t = await getTranslations("router");
    if (error instanceof z.ZodError) return { error: t("equipment.errors.invalid") };
    try {
        const refusal = service.refusalFrom(error);
        return { error: t(`equipment.errors.${refusal.code}`), code: refusal.code };
    } catch {
        console.error("polaris: an access change failed:", error);
        return { error: t("errors.generic") };
    }
}

async function audited(action: string, routerId: string, metadata: Record<string, string | number>) {
    const user = await requireAdmin();
    await recordAudit({
        actorId: user.id,
        action,
        targetType: "network-equipment",
        targetId: routerId,
        metadata
    });
}

const target = z.object({ routerId: z.string().uuid(), networkId: shapes.ruleInputSchema.shape.networkId });

export async function readNetworkAccessAction(input: unknown) {
    await requireAdmin();
    try {
        const parsed = target.parse(input);
        return await access.readNetworkAccess(parsed.routerId, parsed.networkId);
    } catch (error) {
        return failed(error);
    }
}

export async function saveRuleAction(input: unknown): Promise<Done> {
    await requireAdmin();
    try {
        const parsed = shapes.ruleInputSchema.parse(input);
        const outcome = await access.saveRule(parsed, undefined, (await clientIp()) ?? null);
        await audited("router.equipment.access.rule", parsed.routerId, {
            network: parsed.networkId,
            strict: parsed.strict ? 1 : 0,
            kinds: parsed.kinds ? parsed.kinds.join(",") : "any"
        });
        return { outcome };
    } catch (error) {
        return failed(error);
    }
}

export async function decideAction(input: unknown): Promise<Done> {
    await requireAdmin();
    try {
        const parsed = shapes.decideInputSchema.parse(input);
        const outcome = await access.decide(parsed, undefined, (await clientIp()) ?? null);
        const meta = { network: parsed.networkId, devices: parsed.macs.length };
        if (parsed.decision === "approve")
            await audited("router.equipment.access.approve", parsed.routerId, meta);
        else if (parsed.decision === "deny")
            await audited("router.equipment.access.deny", parsed.routerId, meta);
        else await audited("router.equipment.access.forget", parsed.routerId, meta);
        return { outcome };
    } catch (error) {
        return failed(error);
    }
}

export async function exportApprovedAction(input: unknown) {
    await requireAdmin();
    try {
        const parsed = target.parse(input);
        return { csv: await access.exportApproved(parsed.routerId, parsed.networkId) };
    } catch (error) {
        return failed(error);
    }
}

export async function listGrantsAction(routerId: string) {
    await requireAdmin();
    try {
        return await access.listGrants(z.string().uuid().parse(routerId));
    } catch (error) {
        return failed(error);
    }
}

export async function saveGrantAction(input: unknown): Promise<Done> {
    await requireAdmin();
    try {
        const parsed = shapes.grantInputSchema.parse(input);
        const saved = await access.saveGrant(parsed, undefined, (await clientIp()) ?? null);
        await audited("router.equipment.access.grant", parsed.routerId, {
            mac: parsed.mac,
            start: parsed.start,
            end: parsed.end
        });
        return { outcome: saved.outcome };
    } catch (error) {
        return failed(error);
    }
}

export async function removeGrantAction(input: unknown): Promise<Done> {
    await requireAdmin();
    try {
        const parsed = shapes.grantRemoveSchema.parse(input);
        const outcome = await access.removeGrant(parsed);
        await audited("router.equipment.access.grant-remove", parsed.routerId, { id: parsed.id });
        return { outcome };
    } catch (error) {
        return failed(error);
    }
}
