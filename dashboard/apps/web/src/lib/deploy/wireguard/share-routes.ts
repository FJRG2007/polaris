/**
 * The edge file for HTTP port shares (`polaris share`), rendered by a pure function
 * so what Traefik is asked to serve can be asserted in a test: one malformed file
 * in the dynamic directory freezes the whole edge on its last good configuration.
 *
 * Every router carries an explicit priority. A share's hostname ranks with a
 * deployed app's own hostname and a tunnel's (40), under the dashboard's public
 * hostnames (50) and above the compose-label catch-all (10).
 *
 * Access is enforced at the edge, before a request reaches the sharing machine:
 * - password: `forwardAuth` to the dashboard, which checks HTTP Basic credentials
 *   against the stored scrypt hash. The share's id is in the address, never in a
 *   header a visitor could set.
 * - org: the edge guard's require-login rule, the one deployed apps use. The
 *   sign-in hop (`/edge/authorize`) admits only members of the share's organization.
 */

import { encodeGuardRule } from "@polaris/core/waf";
import { endNames, isRouteHostname } from "./tunnel-config";
import { SHARE_TUNNEL_PORT, type ShareAccess } from "@polaris/core";

/** The edge file the shares own. Nothing else writes it. */
export const SHARE_ROUTE_FILE = "polaris-shares.yml";

/** Same rank as an app's or a tunnel's own hostname; see the module comment. */
export const SHARE_ROUTE_PRIORITY = 40;

export interface ShareRoute {
    readonly id: string;
    readonly hostname: string;
    readonly access: ShareAccess;
}

export interface ShareRouteContext {
    /** Where the edge reaches the dashboard, e.g. `http://web:3000`. */
    readonly dashboardOrigin: string;
    /** Where the edge reaches its guard, e.g. `http://polaris-edge-guard:8080`. */
    readonly guardOrigin: string;
    /** Where the guard sends a visitor to sign in: the dashboard's public address. */
    readonly loginUrl: string;
    /** The public keys a login token must be signed with. */
    readonly loginKeys: readonly string[];
}

/** A share's router and service name: `polaris-share-<last 12 hex of the id>`. */
export function shareRouterName(id: string): string {
    return `polaris-share-${endNames(id, "public").helper.slice("wg-pub-".length)}`;
}

/** The address the edge dials: the public end's helper, which owns the namespace. */
export function shareUpstream(id: string): string {
    return `http://${endNames(id, "public").helper}:${SHARE_TUNNEL_PORT}`;
}

function quoted(value: string): string {
    if (/["\\\u0000-\u001f]/.test(value)) throw new Error("An edge value is not plain text");
    return `"${value}"`;
}

export function renderShareRoutes(
    routes: readonly ShareRoute[],
    context: ShareRouteContext
): string {
    const usable = routes.filter((route) => isRouteHostname(route.hostname));
    const middlewares = [
        "  middlewares:",
        "    polaris-share-https:",
        "      redirectScheme:",
        "        scheme: https",
        "        permanent: true"
    ];
    if (usable.length === 0) return `http:\n${middlewares.join("\n")}\n`;
    const routers = ["  routers:"];
    const services = ["  services:"];
    let guardDefined = false;
    for (const route of usable) {
        const name = shareRouterName(route.id);
        const rule = quoted(`Host(\`${route.hostname}\`)`);
        const chain: string[] = [];
        if (route.access === "password") {
            middlewares.push(
                `    ${name}-gate:`,
                "      forwardAuth:",
                `        address: ${quoted(`${context.dashboardOrigin}/api/shares/gate/${route.id}`)}`
            );
            chain.push(`${name}-gate`);
        } else if (route.access === "org") {
            const encoded = encodeGuardRule({
                deny: [],
                requireLogin: true,
                loginUrl: context.loginUrl,
                loginAllowLists: [],
                loginDeny: [],
                keys: [...context.loginKeys],
                browserIntegrity: false,
                sqlInjectionProtection: false,
                xssProtection: false,
                emailObfuscation: false,
                presets: [],
                rules: []
            });
            middlewares.push(
                `    ${name}-ctx:`,
                "      headers:",
                "        customRequestHeaders:",
                `          X-Polaris-Waf: ${quoted(encoded)}`
            );
            if (!guardDefined) {
                middlewares.push(
                    "    polaris-share-guard:",
                    "      forwardAuth:",
                    `        address: ${quoted(`${context.guardOrigin}/authz`)}`
                );
                guardDefined = true;
            }
            chain.push(`${name}-ctx`, "polaris-share-guard");
        }
        routers.push(
            `    ${name}:`,
            `      rule: ${rule}`,
            "      entryPoints: [websecure]",
            `      priority: ${SHARE_ROUTE_PRIORITY}`,
            `      service: ${name}`,
            ...(chain.length > 0 ? [`      middlewares: [${chain.join(", ")}]`] : []),
            "      tls:",
            "        certResolver: letsencrypt",
            `    ${name}-http:`,
            `      rule: ${rule}`,
            "      entryPoints: [web]",
            `      priority: ${SHARE_ROUTE_PRIORITY}`,
            `      service: ${name}`,
            "      middlewares: [polaris-share-https]"
        );
        services.push(
            `    ${name}:`,
            "      loadBalancer:",
            "        servers:",
            `          - url: ${quoted(shareUpstream(route.id))}`
        );
    }
    return `http:\n${[...middlewares, ...routers, ...services].join("\n")}\n`;
}
