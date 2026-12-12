/**
 * Whether an inform's source address is a device on the LAN. A device informs
 * over IPv4, at the IPv4 address it was given, and the edge sees its own LAN
 * address. Anything inside a Docker network this container sits on is refused:
 * a public IPv6 visitor reaches a published port from such a bridge's gateway,
 * and a container there could state any address it likes.
 *
 * Server-only.
 */

import { isIP } from "node:net";
import { networkInterfaces } from "node:os";
import { ipInCidr, isPrivateIp } from "@polaris/core";

/** The IPv4 subnets of this container's own interfaces, loopback left out. */
export function ownSubnets(): string[] {
    return Object.values(networkInterfaces())
        .flatMap((entries) => entries ?? [])
        .filter((entry) => entry.family === "IPv4" && !entry.internal && entry.cidr)
        .map((entry) => entry.cidr as string);
}

export function lanSource(
    raw: string | null | undefined,
    bridges: readonly string[] = ownSubnets()
): string | null {
    const source = raw?.trim() ?? "";
    if (isIP(source) !== 4 || !isPrivateIp(source) || ipInCidr(source, "127.0.0.0/8")) return null;
    return bridges.some((cidr) => ipInCidr(source, cidr)) ? null : source;
}
