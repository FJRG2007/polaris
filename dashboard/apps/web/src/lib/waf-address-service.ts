/**
 * Blocking one address, and letting it back in, by somebody's hand: the firewall's
 * screens and its tools go through here, so both leave the same trace.
 */

import * as intel from "@/lib/waf-intel-service";
import { recordAudit } from "@/lib/audit-service";
import { liftHostBlocks } from "@/lib/waf-ssh-service";
import { accountsAtAddress } from "@/lib/address-accounts";
import { isOwnNetworkAddress, readOwnNetworks } from "@/lib/own-networks";

/** Lift a ban everywhere it is held. */
export async function liftAddress(actorId: string, ip: string): Promise<void> {
    await intel.removeWafBan(ip);
    // The edge is only half of where a ban lives; the SSH jail drops the address
    // in each machine's own firewall, and a row deleted here left that in place.
    await liftHostBlocks(ip).catch((error) => {
        console.error("polaris: could not lift a host-level block:", error);
    });
    await recordAudit({ actorId, action: "waf.ban.lift", targetType: "ip", targetId: ip });
}

/** Why blocking an address would hurt the person asking for it, or null. */
export type BlockHazard = "trusted" | "own-network" | "yours" | null;

export async function blockHazard(actorId: string, ip: string): Promise<BlockHazard> {
    const [trusted, networks, accounts] = await Promise.all([
        intel.wafTrustedAddresses(),
        readOwnNetworks(),
        accountsAtAddress(ip)
    ]);
    if (trusted.includes(ip)) return "trusted";
    if (intel.isContainerAddress(ip) || isOwnNetworkAddress(ip, networks)) return "own-network";
    return accounts.list.some((account) => account.id === actorId) ? "yours" : null;
}

/** Ban an address until a moment, or until somebody lifts it. */
export async function blockAddress(
    actorId: string,
    input: { readonly ip: string; readonly until: Date | null; readonly note: string }
): Promise<void> {
    await intel.recordWafBan({
        ip: input.ip,
        reason: "manual",
        source: "manual",
        note: input.note.slice(0, 200),
        until: input.until
    });
    await intel.publishWafIntel();
    await recordAudit({
        actorId,
        action: "waf.ban.add",
        targetType: "ip",
        targetId: input.ip,
        metadata: { until: input.until?.toISOString() ?? null }
    });
}
