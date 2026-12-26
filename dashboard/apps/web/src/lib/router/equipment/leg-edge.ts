/**
 * The edge route that holds devices on isolated networks to the dashboard.
 *
 * hostd lets https in on the address Polaris holds on such a network, and the
 * edge routes by host name, so without this a device there would be served any
 * deployed app it named. This router matches by source instead: whatever Host is
 * asked from one of those subnets, the dashboard answers.
 *
 * Priority 99, in the scheme CLAUDE.md lays out: above every app, tunnel and
 * hostname router (60 and under), and below Polaris's own path routers and names
 * (100 and up: `/api/deploy/ws`, `/livekit`, the API hostname, the guarded call
 * path), which a device keeps reaching as before. Only `websecure`: 443 is the
 * one port the door opens. The source is the device's own address, since docker's
 * DNAT of a published port keeps it.
 */

import { networkCidr } from "./legs";
import { NO_ROUTES_FILE } from "@polaris/core";
import { dashboardOrigin } from "@/lib/domain-edge";
import { writeDynamicFile } from "@/lib/traefik-dynamic";

export const LEG_ROUTE_FILE = "polaris-isolated-networks.yml";
export const LEG_ROUTE_PRIORITY = 99;
const ROUTER = "polaris-isolated-networks";

/** Pure. `networks` are IPv4 network CIDRs; anything else is refused. */
export function renderLegRoute(networks: readonly string[], origin: string): string {
    if (!/^https?:\/\/[A-Za-z0-9.:[\]-]+$/.test(origin)) throw new Error("bad origin");
    for (const network of networks) {
        const [address = "", prefix = ""] = network.split("/");
        if (networkCidr(address, Number(prefix)) !== network) throw new Error("bad network");
    }
    if (networks.length === 0) return NO_ROUTES_FILE;
    const rule = networks.map((network) => `ClientIP(\`${network}\`)`).join(" || ");
    return [
        "http:",
        "  routers:",
        `    ${ROUTER}:`,
        `      rule: "${rule}"`,
        "      entryPoints: [websecure]",
        `      priority: ${LEG_ROUTE_PRIORITY}`,
        `      service: ${ROUTER}`,
        "      tls: {}",
        "  services:",
        `    ${ROUTER}:`,
        "      loadBalancer:",
        "        servers:",
        `          - url: "${origin}"`,
        ""
    ].join("\n");
}

/** Throws when the edge cannot be written, so the caller keeps the door shut. */
export async function syncLegRoute(networks: readonly string[]): Promise<void> {
    await writeDynamicFile(LEG_ROUTE_FILE, renderLegRoute(networks, dashboardOrigin()));
}
