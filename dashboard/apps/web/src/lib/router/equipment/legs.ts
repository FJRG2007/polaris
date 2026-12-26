/**
 * Legs: the address Polaris holds on an isolated network so Places reaches the
 * devices there as if they were on the server's own LAN.
 *
 * Pure: the address a network gives Polaris, the DHCP pool that leaves it out,
 * the set the host daemon is asked for, and the server's port found by its MAC.
 */

import { isRosPortName } from "./port-roles";
import { dhcpRange } from "@/lib/vpn/networks";
import { wanPortsOf, type RouterOs } from "./routeros";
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

/** The network an address and prefix sit on, written as a CIDR, or null for anything not IPv4. */
export function networkCidr(address: string, prefix: number): string | null {
    const octets = address.split(".").map((part) => Number.parseInt(part, 10));
    if (octets.length !== 4 || octets.some((octet) => !(octet >= 0 && octet <= 255))) return null;
    if (!Number.isInteger(prefix) || prefix < 1 || prefix > 32) return null;
    const value = ((octets[0]! << 24) | (octets[1]! << 16) | (octets[2]! << 8) | octets[3]!) >>> 0;
    const mask = ~((1 << (32 - prefix)) - 1) >>> 0;
    const base = (value & mask) >>> 0;
    return `${[base >>> 24, (base >>> 16) & 255, (base >>> 8) & 255, base & 255].join(".")}/${prefix}`;
}

export interface LegSpec {
    readonly vlan: number;
    readonly address: string;
    readonly prefix: number;
    /** Guests sign in through the captive portal here: the host lets port 80 in on this leg's address. */
    readonly portal?: true;
    /** The host lets https in on this leg's address, so devices here reach Polaris. Never for guests. */
    readonly edge?: true;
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
        if (!address) return [];
        const leg = { vlan: network.vlan, address, prefix: prefixOf(network.cidr) };
        if (network.portal) return [{ ...leg, portal: true as const }];
        return [network.role === "guest" ? leg : { ...leg, edge: true as const }];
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
 * learned on ports that belong to no bridge, which no host table lists. What is behind
 * an internet port is the provider's side: `lines`, the router's `WAN` list and the
 * ports that ask for an address themselves are left out.
 */
export async function readPortHosts(
    router: Pick<RouterOs, "list">,
    lines: readonly string[] = []
): Promise<PortHost[]> {
    const [hosts, arp, interfaces, members, clients] = await Promise.all([
        router.list("/interface/bridge/host"),
        router.list("/ip/arp"),
        router.list("/interface"),
        router.list("/interface/list/member"),
        router.list("/ip/dhcp-client")
    ]);
    const outside = new Set([
        ...lines,
        ...wanPortsOf(members),
        ...clients.filter((one) => one.disabled !== "true").map((one) => one.interface ?? "")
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
    ].filter((one) => !outside.has(one["on-interface"] ?? ""));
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
 * Only ports that can carry the same networks: the ones on the first bridge found, or
 * a single port when none of them belongs to one.
 */
export function portsByMac(hosts: readonly PortHost[], macs: readonly string[]): string[] {
    const found = macs
        .flatMap((mac) => hostByMac(hosts, mac) ?? [])
        .filter((one) => isRosPortName(one["on-interface"]!));
    const bridge = found.find((one) => one.bridge)?.bridge;
    const together = bridge ? found.filter((one) => one.bridge === bridge) : found.slice(0, 1);
    return [...new Set(together.map((one) => one["on-interface"]!))];
}
