/**
 * Dymo IP-fraud gate for outward-facing access (share links and drop points). When
 * the Dymo integration is enabled and configured to verify access IPs, the
 * visitor's IP is checked against the operator's deny rules. Fails open: a missing
 * integration, no key, no IP, or any API/network error all allow access, so a Dymo
 * outage never locks out legitimate visitors.
 *
 * The verdict is remembered per address, because this sits on a public URL: one
 * crawler working through a share link was one paid lookup per hit, for the same
 * address, all day. What is cached is the provider's answer about the address -
 * not the decision about the link - so a link's own rules still apply on every
 * visit.
 */

import { takeServedLookup } from "@/lib/integrations/provider-pause";
import { locateIp, MAIL_DENY_RULES, verifyEmail, verifyIp, type IpPlace } from "@/lib/integrations/dymo";
import { readDymoConfig } from "@/lib/integrations/registry";
import { rememberedVerdict, rememberVerdict } from "@/lib/address-reputation";
import { getIntegrationSecret, getIntegrationState } from "@/lib/integration-service";

/** Whether a visitor IP is allowed by the Dymo integration (allow-on-error). */
export async function dymoIpAllowed(
    ip: string | undefined
): Promise<{ allowed: boolean; reason?: string }> {
    if (!ip) return { allowed: true };
    const state = await getIntegrationState("dymo");
    if (!state?.enabled) return { allowed: true };
    const config = readDymoConfig(state.config);
    if (!config.verifyAccessIp || config.deny.length === 0) return { allowed: true };
    const apiKey = await getIntegrationSecret("dymo");
    if (!apiKey) return { allowed: true };

    const remembered = await rememberedVerdict(ip, "dymo", config.deny);
    if (remembered) {
        return remembered.allow
            ? { allowed: true }
            : { allowed: false, reason: remembered.reason ?? "flagged" };
    }

    if (!(await takeServedLookup("dymo"))) return { allowed: true };

    try {
        const { allow, reasons } = await verifyIp(apiKey, ip, config.deny);
        // Written before the answer is used, so a visitor who reloads is not a
        // second lookup even if the first one turned them away.
        await rememberVerdict(ip, "dymo", config.deny, { allow, reason: reasons[0] ?? null });
        return allow ? { allowed: true } : { allowed: false, reason: reasons[0] ?? "flagged" };
    } catch {
        return { allowed: true };
    }
}

/**
 * Whether an email address a visitor typed into a public form is allowed by the
 * Dymo integration: refused when Dymo holds it as fraudulent (throwaway and
 * temporary inboxes included), impossible, or without anywhere to deliver.
 * Allow-on-error, like `dymoIpAllowed`: no integration, no key, no lookup left
 * in the budget, or the provider unreachable all let the address through.
 */
export async function dymoEmailAllowed(email: string): Promise<{ allowed: boolean; reason?: string }> {
    const state = await getIntegrationState("dymo");
    if (!state?.enabled) return { allowed: true };
    const apiKey = await getIntegrationSecret("dymo");
    if (!apiKey) return { allowed: true };
    if (!(await takeServedLookup("dymo"))) return { allowed: true };
    try {
        const { allow, reasons } = await verifyEmail(apiKey, email, MAIL_DENY_RULES);
        return allow ? { allowed: true } : { allowed: false, reason: reasons[0] ?? "flagged" };
    } catch {
        return { allowed: true };
    }
}

/**
 * Where an address is, from Dymo, when the operator gave it a key. Null with no
 * integration, no key, no lookup left in the budget, or any failure - the caller
 * then falls back to the free providers.
 */
export async function dymoPlace(ip: string): Promise<IpPlace | null> {
    const state = await getIntegrationState("dymo");
    if (!state?.enabled) return null;
    const apiKey = await getIntegrationSecret("dymo");
    if (!apiKey || !(await takeServedLookup("dymo"))) return null;
    try {
        return await locateIp(apiKey, ip);
    } catch {
        return null;
    }
}
