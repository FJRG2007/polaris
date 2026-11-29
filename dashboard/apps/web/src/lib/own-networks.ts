/**
 * This box's own networks, for the firewall's detectors.
 *
 * Behind a router doing hairpin NAT, everybody on the LAN who opens the public name
 * arrives as the router; a detector banning that address bans the household - and on
 * a network with a second Polaris, its probes and health checks too. So no automatic
 * ban lands on a private address of the networks this box sits on, nor on the router
 * (its LAN gateway, or the WAN address it reported over NAT-PMP). The operator can
 * still ban any of them by hand.
 *
 * The networks and gateway come from the mDNS responder, the only process on the host
 * network (`dashboard/mdns/address.mjs`, `lanNetworks`). A responder from before it
 * wrote them leaves only the published LAN addresses, taken as /24s.
 */

import { readFile } from "node:fs/promises";
import { ipInCidr, isCidr, isPrivateIp } from "@polaris/core";
import { getHostLanIps, getRouterWanIp } from "@/lib/host-address";

export interface OwnNetworks {
    /** `address/prefix` of every LAN interface. */
    readonly networks: readonly string[];
    /** Router addresses: the default gateway, the WAN address it reported. */
    readonly routers: readonly string[];
}

/** The responder's `host-ipnets` file, with the LAN addresses as a fallback. Pure. */
export function parseOwnNetworks(raw: string, lanIps: readonly string[]): OwnNetworks {
    const networks: string[] = [];
    const routers: string[] = [];
    for (const line of raw.split("\n").map((entry) => entry.trim())) {
        const gateway = /^gateway (\S+)$/.exec(line);
        if (gateway?.[1]) routers.push(gateway[1]);
        else if (line && isCidr(line)) networks.push(line);
    }
    if (networks.length === 0) networks.push(...lanIps.map((ip) => `${ip}/24`));
    return { networks, routers };
}

/** Whether an automatic ban must spare this address. Pure. */
export function isOwnNetworkAddress(ip: string, own: OwnNetworks): boolean {
    if (own.routers.includes(ip)) return true;
    return isPrivateIp(ip) && own.networks.some((network) => ipInCidr(ip, network));
}

/** This box's networks and routers as the responder last published them. */
export async function readOwnNetworks(): Promise<OwnNetworks> {
    const file = `${process.env.POLARIS_HOST_IP_FILE ?? "/run/polaris-host/host-ip"}nets`;
    const [raw, lanIps, wan] = await Promise.all([
        readFile(file, "utf8").catch(() => ""),
        getHostLanIps().catch(() => [] as string[]),
        getRouterWanIp().catch(() => null)
    ]);
    const own = parseOwnNetworks(raw, lanIps);
    return wan ? { ...own, routers: [...own.routers, wan] } : own;
}
