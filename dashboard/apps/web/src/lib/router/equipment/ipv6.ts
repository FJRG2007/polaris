/**
 * IPv6 on a RouterOS router: a DHCPv6 client on the line asks the provider for a
 * prefix and keeps it in a pool, each network that turns IPv6 on takes a /64 of
 * that pool and advertises it (SLAAC by router advertisement), and the firewall
 * stands ahead of the operator's rules with the defaults a router needs: nothing
 * invalid, replies to what the inside started, ICMPv6 (without it IPv6 does not
 * work at all), and nothing else from a line. Pure.
 */

import type { OwnedRecord } from "./reconcile";

export const IPV6_FILTER = "/ipv6/firewall/filter";
export const IPV6_MENUS = ["/ipv6/dhcp-client", "/ipv6/address", IPV6_FILTER] as const;

/** The pool a line's delegated prefix is kept in. */
export function prefixPool(line: { readonly id: string }): string {
    return `polaris-pd-${line.id}`;
}

interface Ipv6Line {
    readonly id: string;
    readonly ipv6: boolean;
    /** The interface the provider's packets arrive on. */
    readonly device: string;
}

/** The line that gives the networks their prefix: the first in the order they are tried. */
export function prefixLine<T extends { readonly ipv6: boolean }>(lines: readonly T[]): T | null {
    return lines.find((one) => one.ipv6) ?? null;
}

/** The client and the firewall defaults of the lines that carry IPv6. */
export function wanIpv6Records(lines: readonly Ipv6Line[]): OwnedRecord[] {
    const carrying = lines.filter((one) => one.ipv6);
    if (carrying.length === 0) return [];
    const owned: OwnedRecord[] = [];
    for (const line of carrying)
        owned.push({
            menu: "/ipv6/dhcp-client",
            key: `wan:${line.id}:pd`,
            fields: {
                interface: line.device,
                request: "prefix",
                "pool-name": prefixPool(line),
                "pool-prefix-length": "64",
                "add-default-route": "yes",
                "use-peer-dns": "no"
            }
        });
    const rule = (key: string, fields: Record<string, string>) =>
        owned.push({ menu: IPV6_FILTER, key: `wan:v6:${key}`, fields });
    for (const chain of ["input", "forward"] as const) {
        rule(`${chain}:established`, {
            chain,
            "connection-state": "established,related,untracked",
            action: "accept"
        });
        rule(`${chain}:invalid`, { chain, "connection-state": "invalid", action: "drop" });
        rule(`${chain}:icmp`, { chain, protocol: "icmpv6", action: "accept" });
        if (chain === "input")
            for (const line of carrying)
                rule(`input:${line.id}:dhcp`, {
                    chain,
                    "in-interface": line.device,
                    protocol: "udp",
                    "src-address": "fe80::/10",
                    "dst-port": "546",
                    action: "accept"
                });
        for (const line of carrying)
            rule(`${chain}:${line.id}:drop`, {
                chain,
                "in-interface": line.device,
                action: "drop"
            });
    }
    return owned;
}

export const IPV6_WRITABLE: Readonly<Record<string, readonly string[]>> = {
    "/ipv6/dhcp-client": [
        "interface",
        "request",
        "pool-name",
        "pool-prefix-length",
        "add-default-route",
        "use-peer-dns"
    ],
    "/ipv6/address": ["from-pool", "interface", "advertise"],
    [IPV6_FILTER]: [
        "chain",
        "in-interface",
        "in-interface-list",
        "out-interface",
        "out-interface-list",
        "protocol",
        "dst-port",
        "src-address",
        "connection-state",
        "action"
    ]
};
