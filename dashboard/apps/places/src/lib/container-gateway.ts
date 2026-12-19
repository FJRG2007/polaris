/**
 * The address of the machine as seen from inside Polaris's own container: the
 * gateway of its default route.
 *
 * A service that runs on the host's network (the Matter bridge) listens on the
 * gateway address of each container network and on nothing the LAN can reach.
 * The gateway of a network this container is on always answers, whatever else the
 * machine has: `host.docker.internal` points at the default bridge, which can be
 * down on a machine whose containers all run on their own networks.
 *
 * Server-only.
 */

import { readFile } from "node:fs/promises";

/** The default route's gateway out of `/proc/net/route`, as dotted IPv4, or null. */
export function gatewayFromRoutes(table: string): string | null {
    for (const line of table.split("\n").slice(1)) {
        const [, destination, gateway] = line.trim().split(/\s+/);
        if (destination !== "00000000" || !gateway || !/^[0-9A-Fa-f]{8}$/.test(gateway)) continue;
        // The kernel writes the address as a little-endian hex word.
        const bytes = gateway.match(/../g)!.map((pair) => Number.parseInt(pair, 16)).reverse();
        if (bytes.every((byte) => byte === 0)) continue;
        return bytes.join(".");
    }
    return null;
}

/** This container's gateway, or null outside Linux or without a default route. */
export async function ownGateway(): Promise<string | null> {
    try {
        return gatewayFromRoutes(await readFile("/proc/net/route", "utf8"));
    } catch {
        return null;
    }
}
