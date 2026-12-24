/**
 * Whether an inform's source address is a device on this server's own LAN.
 *
 * "Private" is not enough: deployed apps share a Docker network with the edge
 * (`polaris-proxy`), so a container there reaches `/inform` from a private
 * 172.x address the dashboard has no interface on and cannot list. So the
 * source has to be inside the /24 of one of the host's LAN addresses, which the
 * mDNS responder on the host network publishes. Docker never hands out a
 * network that overlaps a route the host already has, and any Docker pool that
 * contains that /24 would overlap the LAN's own route, so no container address
 * can fall inside it. On top of that, anything in this container's own
 * networks and the relay's fixed network is refused outright.
 *
 * The cost: a device in another subnet of a larger LAN, or behind a router on a
 * separate management network, is not served. Adopting by address says so.
 *
 * Server-only.
 */

import { isIP } from "node:net";
import { networkInterfaces } from "node:os";
import { getHostLanIps } from "@/lib/host-address";
import { ipInCidr, isPrivateIp } from "@polaris/core";

/** The relay's house end and the edge: fixed in the compose file. */
const RELAY_NETWORK = "10.213.254.0/29";

/** The IPv4 subnets of this container's own interfaces, loopback left out. */
export function ownSubnets(): string[] {
    return Object.values(networkInterfaces())
        .flatMap((entries) => entries ?? [])
        .filter((entry) => entry.family === "IPv4" && !entry.internal && entry.cidr)
        .map((entry) => entry.cidr as string);
}

/** The /24 around each of the host's LAN addresses. */
export function lanSubnets(hostIps: readonly string[]): string[] {
    return [
        ...new Set(
            hostIps
                .filter((ip) => isIP(ip) === 4 && isPrivateIp(ip))
                .map((ip) => `${ip.split(".").slice(0, 3).join(".")}.0/24`)
        )
    ];
}

/** `raw` when it is an address on the host's LAN, else null. */
export function lanSource(
    raw: string | null | undefined,
    allowed: readonly string[],
    bridges: readonly string[] = ownSubnets()
): string | null {
    const source = raw?.trim() ?? "";
    if (isIP(source) !== 4 || !isPrivateIp(source) || ipInCidr(source, "127.0.0.0/8")) return null;
    if (ipInCidr(source, RELAY_NETWORK) || bridges.some((cidr) => ipInCidr(source, cidr)))
        return null;
    return allowed.some((cidr) => ipInCidr(source, cidr)) ? source : null;
}

/** Whether a device address typed by the operator is one informs would be accepted from. */
export async function onHostLan(address: string): Promise<boolean> {
    return lanSource(address, lanSubnets(await getHostLanIps()), []) !== null;
}

/**
 * The address the edge itself saw. On the `web` entrypoint no proxy is trusted,
 * so Traefik drops whatever forwarding headers a client sent and writes its own:
 * X-Forwarded-For is then the one hop it appended, and X-Real-Ip the same
 * address. Both must agree; a chain of several hops did not come from the edge.
 */
export function edgeSource(headers: Headers): string | null {
    const hops = (headers.get("x-forwarded-for") ?? "")
        .split(",")
        .map((hop) => hop.trim())
        .filter(Boolean);
    const real = headers.get("x-real-ip")?.trim() ?? "";
    if (hops.length !== 1 || hops[0] !== real) return null;
    return real;
}

export async function informSource(headers: Headers): Promise<string | null> {
    const seen = edgeSource(headers);
    if (!seen) return null;
    return lanSource(seen, lanSubnets(await getHostLanIps()));
}
