/**
 * The edge route a TV fetches a cast from: `/cast/<token>/<name>` on plain HTTP
 * port 80, rewritten onto the dashboard's own media route.
 *
 * A TV cannot sign in and will not trust the install's certificate, so this is
 * a host-less path router at priority 100 beside the other device routes
 * (`/inform`), ahead of the dashboard's hostname routers that would redirect it
 * to https. Private source addresses only, GET and HEAD only. Written on every
 * start so an existing install gets it with the update.
 */

import { writeDynamicFile } from "@/lib/traefik-dynamic";

export const CAST_ROUTE_FILE = "polaris-cast.yml";
const ROUTER = "polaris-cast-media";
const PRIORITY = 100;
const LAN_RANGES = ["10.0.0.0/8", "172.16.0.0/12", "192.168.0.0/16", "169.254.0.0/16", "100.64.0.0/10"];

export function renderCastRoute(origin: string): string {
    if (!/^https?:\/\/[A-Za-z0-9.:[\]-]+$/.test(origin)) throw new Error("bad origin");
    return [
        "http:",
        "  routers:",
        `    ${ROUTER}:`,
        '      rule: "PathPrefix(`/cast/`) && (Method(`GET`) || Method(`HEAD`))"',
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
        "      replacePathRegex:",
        '        regex: "^/cast/(.*)$"',
        '        replacement: "/api/cast/media/$1"',
        ""
    ].join("\n");
}

/** Best effort: a failure is logged, and a cast then says the device could not reach Polaris. */
export async function syncCastRoute(origin: string): Promise<void> {
    try {
        await writeDynamicFile(CAST_ROUTE_FILE, renderCastRoute(origin));
    } catch (error) {
        console.error("polaris: publishing the cast route failed:", error instanceof Error ? error.message : error);
    }
}
