"use server";

/**
 * Polar settings > API: the deployment's gateway options, for an administrator.
 * Keys, URL tokens and client profiles are made under Account > API keys, with
 * their own actions there.
 */

import { recordAudit } from "@/lib/audit-service";
import { gatewayCaller, type Result } from "@/lib/polar/gateway/caller";
import { gatewaySettingsInput, saveGatewaySettings, type GatewaySettings } from "@/lib/polar/gateway/settings";

/** The deployment's gateway options. Administrators only. */
export async function saveGatewayOptions(input: unknown): Promise<Result<GatewaySettings>> {
    const who = await gatewayCaller(true);
    if ("error" in who) return { ok: false, error: who.error };
    if (!who.user.isAdmin) return { ok: false, error: who.t("gatewayApi.errors.adminOnly") };
    const parsed = gatewaySettingsInput.safeParse(input);
    if (!parsed.success) return { ok: false, error: who.t("gatewayApi.errors.invalid") };
    const saved = await saveGatewaySettings(parsed.data);
    await recordAudit({
        actorId: who.user.id,
        action: "polar.gateway.settings.updated",
        targetType: "setting",
        targetId: "polar.gateway",
        metadata: { cache: saved.cache.enabled, ollama: saved.ollama.mode }
    });
    return { ok: true, value: saved };
}
