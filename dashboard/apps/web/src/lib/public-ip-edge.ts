/**
 * The public address's own route at the edge, rendered by the dashboard so an
 * existing install picks a policy change up from Traefik's watched directory -
 * no `.env` edit and no change to the compose labels.
 *
 * The labels (docker-compose.yml) let a bare public address through only for the
 * setup page and a request carrying the access cookie (`polaris-web-ip-open`, 11).
 * Two more ways in come from here, both at priority 13: above that router and
 * above the domain's closing router (12, `renderDashboardConfig`), under every
 * path router (100+), which keep winning their prefix.
 *
 * - With the access-link policy, a request carrying the credential as a header
 *   (`IP_ACCESS_HEADER`) - what the Polaris apps send, since an extension cannot
 *   set a cookie. Stamped `1` like the labels' router, and verified by the
 *   middleware like the cookie.
 * - With an open or rules policy, every request from outside the private ranges,
 *   stamped `policy`: the dashboard's middleware asks the policy and refuses with
 *   the same plain page as before. Private sources are excluded so a LAN or
 *   Tailscale client keeps the allow-listed router it has always used.
 *
 * Once a domain closes the address (and the policy does not open it), the file
 * holds no routes at all. Pure, so it can be asserted without a filesystem.
 */

import { NO_ROUTES_FILE } from "@polaris/core";
import { dashboardOrigin } from "@/lib/domain-edge";
import type { PublicIpMode } from "@/lib/public-ip-policy";

export const PUBLIC_IP_FILE = "polaris-public-ip.yml";
const ROUTER = "polaris-public-ip";
/** Above the labels' public-address router (11) and the domain's closing router (12), under every path router (100+). */
export const PUBLIC_IP_PRIORITY = 13;

/** The labels' bare-IPv4 host rule, as YAML double-quoted text. */
const IPV4_HOST = "HostRegexp(`^[0-9]{1,3}(\\\\.[0-9]{1,3}){3}$`)";

/** The labels' `polaris-lan-only` default ranges: sources that keep the LAN router. */
export const PRIVATE_SOURCES = [
    "127.0.0.0/8",
    "::1/128",
    "10.0.0.0/8",
    "172.16.0.0/12",
    "192.168.0.0/16",
    "169.254.0.0/16",
    "100.64.0.0/10",
    "fc00::/7",
    "fe80::/10"
] as const;

/** One address or CIDR range, v4 or v6, as Traefik's ClientIP takes it. */
const RANGE = /^(?:\d{1,3}(?:\.\d{1,3}){3}(?:\/\d{1,2})?|[0-9a-f:]*:[0-9a-f:.]*(?:\/\d{1,3})?)$/i;

/**
 * The sources the LAN router serves, read the way its allow list is
 * (`${POLARIS_IP_ACCESS_RANGES:-defaults}` in docker-compose.yml): the install's
 * comma-separated list when it set one, the labels' defaults otherwise. Those
 * sources keep that router, so this one must leave them alone - an install that
 * widened the list to `0.0.0.0/0,::/0` keeps every address on it. An entry that
 * is not a range is skipped rather than written into a rule that would freeze
 * the edge.
 */
export function lanSources(raw: string | undefined = process.env.POLARIS_IP_ACCESS_RANGES): string[] {
    if (!raw?.trim()) return [...PRIVATE_SOURCES];
    const ranges = raw
        .split(",")
        .map((entry) => entry.trim())
        .filter((entry) => RANGE.test(entry));
    return ranges.length > 0 ? [...new Set(ranges)] : [...PRIVATE_SOURCES];
}

/**
 * The edge config for the public address. `open` is whether it is open at all
 * (`publicIpOpen`): false is a domain that closed it.
 */
export function renderPublicIpConfig(input: {
    readonly mode: PublicIpMode;
    readonly open: boolean;
    /** The LAN router's sources (`lanSources`). */
    readonly lan?: readonly string[];
}): string {
    if (!input.open) return NO_ROUTES_FILE;
    // One ClientIP per matcher: Traefik v3 takes a single value in each.
    const outside = (input.lan ?? lanSources()).map((range) => `!ClientIP(\`${range}\`)`).join(" && ");
    const policy = input.mode !== "link";
    const rule = policy ? `${IPV4_HOST} && ${outside}` : `${IPV4_HOST} && HeaderRegexp(\`X-Polaris-Ip-Access\`, \`.+\`)`;
    return [
        "http:",
        "  routers:",
        `    ${ROUTER}:`,
        `      rule: "${rule}"`,
        "      entryPoints: [websecure]",
        `      priority: ${PUBLIC_IP_PRIORITY}`,
        `      service: ${ROUTER}`,
        `      middlewares: [${ROUTER}-stamp]`,
        "      tls: {}",
        `    ${ROUTER}-http:`,
        `      rule: "${rule}"`,
        "      entryPoints: [web]",
        `      priority: ${PUBLIC_IP_PRIORITY}`,
        `      service: ${ROUTER}`,
        `      middlewares: [${ROUTER}-redirect-https]`,
        "  services:",
        `    ${ROUTER}:`,
        "      loadBalancer:",
        "        servers:",
        `          - url: "${dashboardOrigin()}"`,
        "  middlewares:",
        `    ${ROUTER}-stamp:`,
        "      headers:",
        "        customRequestHeaders:",
        `          X-Polaris-Public-Ip: "${policy ? "policy" : "1"}"`,
        `    ${ROUTER}-redirect-https:`,
        "      redirectScheme:",
        "        scheme: https",
        "        permanent: true",
        ""
    ].join("\n");
}
