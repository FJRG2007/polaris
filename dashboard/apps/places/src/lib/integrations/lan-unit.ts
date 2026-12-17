/**
 * Where a unit on the local network is: an address somebody typed, or every
 * address on this server's own subnet to look through.
 *
 * Shared by the drivers that speak UDP to units on the LAN (Gree, Philips). A
 * subnet is looked through one address at a time because a broadcast from the
 * web container's Docker bridge never reaches the LAN, while a datagram to one
 * address does and its answer comes back through the same NAT entry.
 *
 * Server-only.
 */

import { isIP } from "node:net";
import { deviceHost } from "./lan-http";
import { host } from "@polaris/app-host";
import { isLocalAddress } from "@polaris/core";
import { HomeError } from "../home-error";
import { lookup } from "node:dns/promises";
import { hostsInCidr } from "../discovery";
import { DriverError } from "../drivers/contract";
import { forbiddenAddress, forbiddenError } from "./lan-address";

/** A typed address, as the IPv4 address it is, refused when it is one no unit
 *  is ever at. */
export async function unitAddressOf(typed: string): Promise<string> {
    const name = deviceHost(typed);
    if (!name) throw new HomeError("Write the address as 192.168.1.30, with no path");
    let address = name;
    if (isIP(name) !== 4) {
        try {
            address = (await lookup(name, { family: 4 })).address;
        } catch {
            throw new DriverError("The device could not be reached.", "unreachable");
        }
    }
    if (forbiddenAddress(address)) throw forbiddenError();
    return address;
}

/** The networks the host holds a leg on (`host.networkLegs`), none where there
 *  is no daemon, no leg, or a dashboard that predates the call. */
async function legNetworks(): Promise<Array<{ network: string; address: string }>> {
    try {
        return (await host.networkLegs.legNetworks()) ?? [];
    } catch {
        return [];
    }
}

/** Every other address on this server's own /24 and on every network it holds
 *  a leg on, or none where neither is known. A leg is reached the same way the
 *  LAN is - a datagram to one address goes out through the host - so a unit on
 *  another Wi-Fi or VLAN is found by the scan that finds one on this network. */
export async function subnetTargets(): Promise<string[]> {
    const [own, legs] = await Promise.all([
        host.hostAddress.getHostLanIp().catch(() => null),
        legNetworks()
    ]);
    const targets = new Set<string>();
    if (own)
        for (const address of hostsInCidr(`${own}/24`)) if (address !== own) targets.add(address);
    for (const leg of legs) {
        for (const address of hostsInCidr(leg.network))
            if (address !== leg.address) targets.add(address);
    }
    return [...targets];
}

/** Whether an IPv4 address is inside a CIDR. */
function inCidr(address: string, cidr: string): boolean {
    const [base, bits] = cidr.split("/");
    const prefix = Number.parseInt(bits ?? "", 10);
    if (!base || isIP(address) !== 4 || isIP(base) !== 4 || !(prefix >= 1 && prefix <= 32))
        return false;
    const number = (text: string) =>
        text.split(".").reduce((total, part) => total * 256 + Number.parseInt(part, 10), 0);
    const size = 2 ** (32 - prefix);
    return Math.floor(number(address) / size) === Math.floor(number(base) / size);
}

/** A lookup from an address to the leg network it is on, as a CIDR, or null
 *  where it is on this server's own network: what a scan result says about
 *  where a unit is, only when that is somewhere else. Reads the legs once. */
export async function legNetworkLookup(): Promise<(address: string) => string | null> {
    const legs = await legNetworks();
    return (address) => legs.find((leg) => inCidr(address, leg.network))?.network ?? null;
}

/** The /24 an IPv4 address is on, written as a network ("192.168.1.0/24"), or
 *  null for anything that is not an IPv4 address. */
export function networkOf(address: string): string | null {
    if (isIP(address) !== 4) return null;
    return `${address.split(".").slice(0, 3).join(".")}.0/24`;
}

/** This server's own network, the one a scan looks through, or null where its
 *  address on the LAN is not known (the limited edition has no host daemon). */
export async function ownNetwork(): Promise<string | null> {
    const own = await host.hostAddress.getHostLanIp().catch(() => null);
    return own ? networkOf(own) : null;
}

/** Every other address on the /24 an address is on: where a unit that was on
 *  another network than Polaris's is looked for after it moves. Only in the
 *  private ranges a home network is built from: a unit typed with a public
 *  address is never a reason to knock on its neighbors. */
export function subnetAround(address: string): string[] {
    const network = isLocalAddress(address) ? networkOf(address) : null;
    return network ? hostsInCidr(network).filter((entry) => entry !== address) : [];
}
