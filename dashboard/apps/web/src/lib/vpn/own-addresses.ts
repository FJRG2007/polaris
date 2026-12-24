/**
 * Where this Polaris is reached from the internet: its public hostnames, and the
 * IPv4 addresses the public resolvers give for them. A Tor node lets traffic to
 * exactly these addresses (web ports only) leave directly instead of through Tor,
 * so Polaris sees the node's own address and can tell the account's own VPN from
 * a shared Tor exit (`./own-exit`).
 *
 * Asked of the public resolvers, not this machine's: inside the house a name can
 * answer with a LAN address, which a node elsewhere cannot use. When Polaris is
 * reached through the relay its names point at the relay, which hands the
 * visitor's own address on to the edge, so the relay's address is the one wanted.
 *
 * A failed lookup keeps the last answer: a resolver's bad minute must not take the
 * exception away from every Tor node and put it back five minutes later.
 *
 * Server-only.
 */

import { dashboardHosts } from "@/lib/domain-edge";
import { publicResolver } from "@/lib/dns/public-resolver";

export interface PolarisAddresses {
    /** The public hostnames, lowercased. */
    readonly hosts: readonly string[];
    /** Their IPv4 addresses, as the public resolvers answer. */
    readonly addresses: readonly string[];
}

const TTL_MS = 5 * 60_000;
/** Bounded, so a long list of extra domains cannot grow a node's rules without end. */
const MOST_HOSTS = 16;
const MOST_ADDRESSES = 32;

let kept: { at: number; value: PolarisAddresses } | null = null;

async function addressesOf(hosts: readonly string[]): Promise<string[] | null> {
    const resolver = publicResolver();
    let failed = false;
    const found = await Promise.all(
        hosts.map((host) =>
            resolver.resolve4(host).catch((error: { code?: string }) => {
                // No such name or no A record is an answer; anything else is not.
                if (error?.code !== "ENOTFOUND" && error?.code !== "ENODATA") failed = true;
                return [] as string[];
            })
        )
    );
    return failed ? null : [...new Set(found.flat())].sort().slice(0, MOST_ADDRESSES);
}

/** This Polaris's public names and addresses. Never throws: no answer is none. */
export async function polarisAddresses(now = Date.now()): Promise<PolarisAddresses> {
    if (kept && now - kept.at < TTL_MS) return kept.value;
    try {
        const hosts = (await dashboardHosts()).slice(0, MOST_HOSTS).sort();
        const addresses = await addressesOf(hosts);
        if (addresses === null) return kept?.value ?? { hosts, addresses: [] };
        const value = { hosts, addresses };
        kept = { at: now, value };
        return value;
    } catch (error) {
        console.error("polaris: could not read this Polaris's public addresses:", error);
        return kept?.value ?? { hosts: [], addresses: [] };
    }
}

/** Forget the kept answer. For tests. */
export function forgetPolarisAddresses(): void {
    kept = null;
}
