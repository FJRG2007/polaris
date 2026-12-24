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
import { clientIp } from "@/lib/request-context";
import * as apply from "@/lib/router/equipment/clients/apply";
import * as policies from "@/lib/router/equipment/clients/policies";
import * as clients from "@/lib/router/equipment/clients/service";

type Failure = { error: string; code?: service.EquipmentRefusalCode };
type Result = Failure | { error?: undefined; outcome: apply.ChangeOutcome };

async function failed(error: unknown): Promise<Failure> {
    const t = await getTranslations("router");
    if (error instanceof z.ZodError) return { error: t("equipment.errors.invalid") };
    try {
        const refusal = service.refusalFrom(error);
        return { error: t(`equipment.errors.${refusal.code}`), code: refusal.code };
    } catch {
        console.error("polaris: a device change failed:", error);
        return { error: t("errors.generic") };
    }
}

async function audited(
    action: string,
    routerId: string,
    value: string,
    field = "mac"
): Promise<void> {
    const user = await requireAdmin();
    await recordAudit({
        actorId: user.id,
        action,
        targetType: "network-equipment",
        targetId: routerId,
        metadata: { [field]: value }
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

export async function blockClientAction(
    input: unknown
): Promise<Failure | { error?: undefined; outcome: apply.BlockOutcome }> {
    await requireAdmin();
    try {
        const parsed = apply.blockSchema.parse(input);
        const outcome = await apply.setBlocked(parsed, undefined, (await clientIp()) ?? null);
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

/** Disconnects a device once; it can come back. */
export async function kickClientAction(
    input: unknown
): Promise<Failure | { error?: undefined; outcome: apply.KickOutcome }> {
    await requireAdmin();
    try {
        const parsed = apply.kickSchema.parse(input);
        const outcome = await apply.kickClient(parsed, undefined, (await clientIp()) ?? null);
        await audited("router.equipment.client.kick", parsed.routerId, parsed.mac);
        return { outcome };
    } catch (error) {
        return failed(error);
    }
}

/** Sends a device away for a while, or lets it back in before its time. */
export async function timeoutClientAction(input: unknown): Promise<Result> {
    await requireAdmin();
    try {
        const parsed = apply.timeoutInputSchema.parse(input);
        const outcome = await apply.setTimedOut(parsed, undefined, (await clientIp()) ?? null);
        await audited(
            parsed.minutes === null
                ? "router.equipment.client.timeoutEnd"
                : "router.equipment.client.timeout",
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

/** Keeps a device off the internet or named places, always or in a window of the week. */
export async function restrictClientAction(input: unknown): Promise<Result> {
    await requireAdmin();
    try {
        const parsed = apply.restrictSchema.parse(input);
        const outcome = await apply.setRestriction(parsed, undefined, (await clientIp()) ?? null);
        await audited("router.equipment.client.restrict", parsed.routerId, parsed.mac);
        return { outcome };
    } catch (error) {
        return failed(error);
    }
}

type PolicyList =
    | { error: string }
    | ({ error?: undefined } & { items: policies.PolicyView[]; capped: number; cappedMax: number });

export async function listPoliciesAction(routerId: string): Promise<PolicyList> {
    await requireAdmin();
    try {
        const found = await policies.listPolicies(z.string().uuid().parse(routerId));
        return { items: found.policies, capped: found.capped, cappedMax: found.cappedMax };
    } catch (error) {
        return failed(error);
    }
}

export async function savePolicyAction(input: unknown): Promise<Result> {
    await requireAdmin();
    try {
        const parsed = policies.savePolicySchema.parse(input);
        const outcome = await policies.savePolicy(parsed, undefined, (await clientIp()) ?? null);
        await audited("router.equipment.policy.save", parsed.routerId, parsed.name, "policy");
        return { outcome };
    } catch (error) {
        return failed(error);
    }
}

export async function deletePolicyAction(input: unknown): Promise<Result> {
    await requireAdmin();
    try {
        const parsed = policies.deletePolicySchema.parse(input);
        const outcome = await policies.deletePolicy(parsed);
        await audited("router.equipment.policy.delete", parsed.routerId, parsed.id, "policy");
        return { outcome };
    } catch (error) {
        return failed(error);
    }
}

export async function assignPolicyAction(input: unknown): Promise<Result> {
    await requireAdmin();
    try {
        const parsed = policies.assignSchema.parse(input);
        const outcome = await policies.assignPolicy(parsed, undefined, (await clientIp()) ?? null);
        await audited("router.equipment.client.policy", parsed.routerId, parsed.mac);
        return { outcome };
    } catch (error) {
        return failed(error);
    }
}
