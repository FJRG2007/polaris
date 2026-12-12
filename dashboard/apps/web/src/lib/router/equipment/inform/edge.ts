/**
 * The edge route that carries access points' informs to the dashboard: a POST
 * to `/inform` on plain HTTP port 80, which every install already listens on,
 * rewritten onto the dashboard's own API path. No extra port and no container.
 *
 * Priority 100, with the other host-less path routes: the dashboard's hostname
 * routers (50, 10) on the same entrypoint would otherwise take it and redirect
 * it to HTTPS, which a device does not follow. Private source addresses only:
 * an access point informs from the LAN. Written on every start, so an existing
 * install gets it with the update and a lost file comes back by itself.
 */

import { writeDynamicFile } from "@/lib/traefik-dynamic";

export const INFORM_ROUTE_FILE = "polaris-unifi-inform.yml";
const ROUTER = "polaris-unifi-inform";
/** Where the dashboard answers: under /api, which the page middleware leaves alone. */
export const INFORM_API_PATH = "/api/router/unifi/inform";
const PRIORITY = 100;
/** IPv4 only: a device informs at an IPv4 address. The route itself refuses the container networks. */
const LAN_RANGES = [
    "10.0.0.0/8",
    "172.16.0.0/12",
    "192.168.0.0/16",
    "169.254.0.0/16",
    "100.64.0.0/10"
];

export function renderInformRoute(origin: string): string {
    if (!/^https?:\/\/[A-Za-z0-9.:[\]-]+$/.test(origin)) throw new Error("bad origin");
    return [
        "http:",
        "  routers:",
        `    ${ROUTER}:`,
        '      rule: "Path(`/inform`) && Method(`POST`)"',
        "      entryPoints: [web]",
        `      priority: ${PRIORITY}`,
        `      service: ${ROUTER}`,
        `      middlewares: [${ROUTER}-lan, ${ROUTER}-path]`,
        "  services:",
        `    ${ROUTER}:`,
        "      loadBalancer:",
        "        servers:",
        `          - url: "${origin}"`,
        "  middlewares:",
        `    ${ROUTER}-lan:`,
        "      ipAllowList:",
        `        sourceRange: [${LAN_RANGES.map((range) => `"${range}"`).join(", ")}]`,
        `    ${ROUTER}-path:`,
        "      replacePath:",
        `        path: "${INFORM_API_PATH}"`,
        ""
    ].join("\n");
}

/** Best effort: a failure is logged, and the screen's own check says the route is missing. */
export async function syncInformRoute(origin: string): Promise<void> {
    try {
        await writeDynamicFile(INFORM_ROUTE_FILE, renderInformRoute(origin));
    } catch (error) {
        console.error(
            "polaris: publishing the access point inform route failed:",
            error instanceof Error ? error.message : error
        );
    }
}
