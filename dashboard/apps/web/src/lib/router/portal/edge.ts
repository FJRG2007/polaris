/**
 * The edge route that carries a captive portal's login page to the dashboard: a
 * request for `/guest-portal` on plain HTTP port 80, which a guest's phone makes
 * to the address Polaris holds on the guest network. Rewritten onto the
 * dashboard's own API path, so no extra port and no container.
 *
 * Priority 100, with the other host-less path routes: the dashboard's hostname
 * routers (50, 10) on the same entrypoint would otherwise take it and redirect it
 * to HTTPS, which a phone that has no internet yet cannot follow. Private source
 * addresses only: a guest is on a LAN. Written on every start, so an existing
 * install gets it with the update, and by `writeDynamicFile` like every other
 * file in that directory.
 */

import { PORTAL_PATH } from "./hotspot";
import { writeDynamicFile } from "@/lib/traefik-dynamic";

export const PORTAL_ROUTE_FILE = "polaris-guest-portal.yml";
const ROUTER = "polaris-guest-portal";
/** Where the dashboard answers: under /api, which the page middleware leaves alone. */
export const PORTAL_API_PATH = "/api/router/portal";
export const PORTAL_PRIORITY = 100;
const LAN_RANGES = [
    "10.0.0.0/8",
    "172.16.0.0/12",
    "192.168.0.0/16",
    "169.254.0.0/16",
    "100.64.0.0/10"
];

export function renderPortalRoute(origin: string): string {
    if (!/^https?:\/\/[A-Za-z0-9.:[\]-]+$/.test(origin)) throw new Error("bad origin");
    return [
        "http:",
        "  routers:",
        `    ${ROUTER}:`,
        `      rule: "Path(\`${PORTAL_PATH}\`)"`,
        "      entryPoints: [web]",
        `      priority: ${PORTAL_PRIORITY}`,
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
        `        path: "${PORTAL_API_PATH}"`,
        ""
    ].join("\n");
}

/** Best effort: a failure is logged, and the login page then does not load on the guest network. */
export async function syncPortalRoute(origin: string): Promise<void> {
    try {
        await writeDynamicFile(PORTAL_ROUTE_FILE, renderPortalRoute(origin));
    } catch (error) {
        console.error(
            "polaris: publishing the captive portal route failed:",
            error instanceof Error ? error.message : error
        );
    }
}
