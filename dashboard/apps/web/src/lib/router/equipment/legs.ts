/**
 * Legs: the address Polaris holds on an isolated network so Places reaches the
 * devices there as if they were on the server's own LAN.
 *
 * Pure: the address a network gives Polaris, the DHCP pool that leaves it out,
 * the set the host daemon is asked for, and the server's port found by its MAC.
 */

import { isRosPortName } from "./port-roles";
import { dhcpRange } from "@/lib/vpn/networks";
import type { RouterOs } from "./routeros";
import type { NetworkPlan, RouterNetwork } from "./networks";

type Reach = Pick<RouterNetwork, "cidr" | "gateway" | "polarisReach" | "polarisAddress" | "pool">;

function toNumber(address: string): number {
    return address.split(".").reduce((sum, part) => sum * 256 + Number(part), 0);
}

function toAddress(value: number): string {
    return [24, 16, 8, 0].map((shift) => Math.floor(value / 2 ** shift) % 256).join(".");
}

function prefixOf(cidr: string): number {
    return Number(cidr.split("/")[1] ?? 24);
}

/** Whether Polaris gets a leg on a new network of this role: devices it drives, not guests. */
export function reachesByDefault(role: RouterNetwork["role"]): boolean {
    return role === "iot";
}

/**
 * The address Polaris holds on the network: the one chosen, else the first host
 * after the router's own. Null when the network is not reached.
 */
export function legAddress(network: Reach): string | null {
    if (!network.polarisReach) return null;
    if (network.polarisAddress) return network.polarisAddress;
    const base = toNumber(network.cidr.split("/")[0]!);
    const size = 2 ** (32 - prefixOf(network.cidr));
    const gateway = toNumber(network.gateway);
    for (let offset = 1; offset < size - 1; offset += 1)
        if (base + offset !== gateway) return toAddress(base + offset);
    return null;
}

/** The DHCP ranges of a network, with the Polaris address taken out so it is never leased. */
export function poolRanges(network: Reach): string {
    const { first, last } = network.pool ?? dhcpRange(network.cidr);
    const leg = legAddress(network);
    const [from, to] = [toNumber(first), toNumber(last)];
    const at = leg ? toNumber(leg) : -1;
    if (at < from || at > to) return `${first}-${last}`;
    const parts: string[] = [];
    if (at > from) parts.push(`${first}-${toAddress(at - 1)}`);
    if (at < to) parts.push(`${toAddress(at + 1)}-${last}`);
    return parts.join(",");
}

export interface LegSpec {
    readonly vlan: number;
    readonly address: string;
    readonly prefix: number;
}

/**
 * What the host daemon is asked to hold: one leg per reached network, once the
 * router carries the VLAN to the server's port. Without that port a leg would
 * sit on a network nothing reaches.
 */
export function legSpecs(plan: Pick<NetworkPlan, "networks" | "serverPort">): LegSpec[] {
    if (!plan.serverPort) return [];
    return plan.networks.flatMap((network) => {
        const address = legAddress(network);
        return address ? [{ vlan: network.vlan, address, prefix: prefixOf(network.cidr) }] : [];
    });
}

/** Networks the plan wants Polaris on, which cannot be until the server's port is known. */
export function legsWaitingForPort(plan: Pick<NetworkPlan, "networks" | "serverPort">): string[] {
    return plan.serverPort
        ? []
        : plan.networks.filter((network) => network.polarisReach).map((network) => network.name);
}

/** A device the router has learned behind one of its ports. */
export interface PortHost {
    readonly "mac-address"?: string;
    readonly "on-interface"?: string;
    readonly local?: string;
    /** Missing for a port that belongs to no bridge. */
    readonly bridge?: string;
}

/**
 * Every device the router knows by port: the bridges' host tables, and the addresses
 * learned on ports that belong to no bridge, which no host table lists.
 */
export async function readPortHosts(router: Pick<RouterOs, "list">): Promise<PortHost[]> {
    const [hosts, arp, interfaces] = await Promise.all([
        router.list("/interface/bridge/host"),
        router.list("/ip/arp"),
        router.list("/interface")
    ]);
    const ports = new Set(interfaces.filter((one) => one.type === "ether").map((one) => one.name));
    return [
        ...hosts,
        ...arp
            .filter((one) => one.interface && ports.has(one.interface))
            .map((one) => ({
                "mac-address": one["mac-address"] ?? "",
                "on-interface": one.interface ?? ""
            }))
    ];
}

function hostByMac(hosts: readonly PortHost[], mac: string): PortHost | null {
    const wanted = mac.trim().toLowerCase();
    return (
        hosts.find(
            (host) =>
                (host["mac-address"] ?? "").toLowerCase() === wanted &&
                host.local !== "true" &&
                host["on-interface"]
        ) ?? null
    );
}

/** The router port a host with this MAC sits behind. */
export function serverPortByMac(hosts: readonly PortHost[], mac: string): string | null {
    return hostByMac(hosts, mac)?.["on-interface"] ?? null;
}

/**
 * Every router port these devices sit behind, each once, in the order they are found.
 * Only ports that can carry the same networks: the ones on the first one's bridge.
 */
export function portsByMac(hosts: readonly PortHost[], macs: readonly string[]): string[] {
    const found = macs.flatMap((mac) => hostByMac(hosts, mac) ?? []);
    const together = found.filter((one) => one.bridge === found[0]?.bridge);
    return [...new Set(together.map((one) => one["on-interface"]!))].filter(isRosPortName);
}
