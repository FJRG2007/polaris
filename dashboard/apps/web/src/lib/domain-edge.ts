/**
 * The dashboard's own route at the edge.
 *
 * Deployed apps get their hostnames written into Traefik's watched directory as they
 * are created, but the dashboard's router comes from the compose labels, whose host
 * rule is fixed at `up` time from `POLARIS_PUBLIC_DOMAIN`. Nothing sets that variable,
 * so a domain configured in the admin panel was saved, verified, and then 404'd at the
 * edge - the record pointed here and the edge did not know the name.
 *
 * So the configured public hostnames are published the same way an app's are: a small
 * file the edge hot-reloads, written whenever the domains change and again on startup.
 * A Let's Encrypt certificate and the redirect off :80 come with it, which is what the
 * dashboard's own labels do for the local names.
 */

import { getSetting } from "./setting-store";
import { polarisZoneHost } from "./domain-zones";
import { activeCloudHostname } from "./polaris-cloud/state";
import { resolvePolarisWaf } from "./waf-service";
import { NO_ROUTES_FILE, wafProtectionsNeedGuard, type WafProtections } from "@polaris/core";
import type { WafCustomRule } from "@polaris/core";
import { encodeGuardRule } from "@polaris/core/waf";
import { writeDynamicFile } from "@/lib/traefik-dynamic";

/** The origin the edge dials for the dashboard, by service DNS on the compose network.
 *  By the SERVICE name, never the container's: the container is replaced (and renamed)
 *  by every self-update, and a name that named one particular container resolves to
 *  nothing the first time it is. */
export function dashboardOrigin(): string {
    return process.env.POLARIS_WEB_ORIGIN ?? "http://web:3000";
}

const FILE = "polaris-dashboard.yml";
const ROUTER = "polaris-dashboard";
/** Its own redirect middleware: the file provider merges every file into one config,
 *  so reusing the name the app routes define would be a duplicate definition. */
const REDIRECT = `${ROUTER}-redirect-https`;
/** Between the two. Below the path routers at 100 - the terminal WebSocket and the
 *  call server, neither of which carries a host of its own and both of which have to
 *  keep winning their prefix on these hostnames - and above the compose labels' own
 *  catch-all at 10, so these hostnames get this router's certificate and firewall
 *  rather than the plain one. Stated rather than left to Traefik, which otherwise
 *  ranks by rule length: a few hostnames is enough to overtake a path. */
const PRIORITY = 50;
/** Above the compose labels' public-address routers (11), under every path router (100+). */
const PUBLIC_IP_CLOSED_PRIORITY = 12;
/** The compose labels' `polaris-web-ip-open` rule, as YAML double-quoted text. */
const PUBLIC_IP_OPEN_RULE =
    "HostRegexp(`^[0-9]{1,3}(\\\\.[0-9]{1,3}){3}$`) && (Path(`/oauth/setup`) || PathPrefix(`/_next/`) || HeaderRegexp(`Cookie`, `(^|;\\\\s*)polaris\\\\.ip_access=`))";

/** Suffixes that never get a public certificate, so an ACME order on one is an order
 *  that retries until it is rate-limited. */
const PRIVATE_SUFFIXES = [".local", ".internal", ".localhost", ".lan", ".home.arpa"];

/**
 * A stored domain as the bare hostname to route, or null when it is not a public name.
 * Stored values are whatever was typed - `https://example.com/`, a trailing dot, an
 * uppercase letter - and the ones that are a LAN name or an IP are already served by
 * the compose labels and their internal certificate.
 */
export function publicHostname(value: string | null | undefined): string | null {
    if (!value) return null;
    const host = value
        .trim()
        .toLowerCase()
        .replace(/^[a-z][a-z0-9+.-]*:\/\//, "")
        .replace(/[/?#].*$/, "")
        .replace(/:\d+$/, "")
        .replace(/\.$/, "");
    if (!host || !host.includes(".")) return null;
    if (!/^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/.test(host))
        return null;
    if (/^\d{1,3}(\.\d{1,3}){3}$/.test(host)) return null;
    if (PRIVATE_SUFFIXES.some((suffix) => host.endsWith(suffix))) return null;
    return host;
}

/** The dashboard's own guard middlewares, named apart from the app routes' shared
 *  ones: the file provider merges every file into one config, so a repeated name is
 *  a duplicate definition. */
const WAF_CTX = `${ROUTER}-waf-ctx`;
const WAF_GUARD = `${ROUTER}-waf-guard`;

/** Base URL of the co-located edge guard, as the app routes address it. */
function guardUrl(): string {
    return process.env.POLARIS_EDGE_GUARD_URL ?? "http://polaris-edge-guard:8080";
}

/**
 * Render the edge config for a set of dashboard hostnames. Pure, so what the edge is
 * asked to serve can be asserted without a filesystem.
 *
 * `waf` is the firewall rule for Polaris itself. It applies only to these public
 * hostnames: the LAN names are served by the compose labels and have no route here,
 * which is deliberate - it is what makes "block the public internet" a setting an
 * operator can make from their own network and still undo afterwards.
 *
 * A require-login rule is not honored here. The dashboard already has a login of its
 * own, and sending its visitors round the guard's cross-domain handoff to reach it
 * would be a redirect loop, not a second factor.
 */
export function renderDashboardConfig(
    hosts: readonly string[],
    waf?: DashboardWaf,
    options: { keepPublicIp?: boolean } = {}
): string {
    if (hosts.length === 0) return NO_ROUTES_FILE;
    const rule = hosts.map((host) => `Host(\`${host}\`)`).join(" || ");
    const allow = waf?.allow ?? [];
    const deny = waf?.deny ?? [];
    const rules = waf?.rules ?? [];
    const presets = waf?.presets ?? [];
    const browserIntegrity = waf?.browserIntegrity === true;
    const sqlInjectionProtection = waf?.sqlInjectionProtection === true;
    const xssProtection = waf?.xssProtection === true;
    const protections = waf?.protections;

    const middlewares: string[] = [];
    const definitions: string[] = [
        `    ${REDIRECT}:`,
        "      redirectScheme:",
        "        scheme: https",
        "        permanent: true"
    ];
    if (allow.length > 0) {
        const mw = `${ROUTER}-allow`;
        middlewares.push(mw);
        definitions.push(
            `    ${mw}:`,
            "      ipAllowList:",
            `        sourceRange: [${allow.map((entry) => `"${entry}"`).join(", ")}]`
        );
    }
    if (
        deny.length > 0 ||
        presets.length > 0 ||
        rules.length > 0 ||
        browserIntegrity ||
        sqlInjectionProtection ||
        xssProtection ||
        wafProtectionsNeedGuard(protections)
    ) {
        middlewares.push(WAF_CTX, WAF_GUARD);
        definitions.push(
            `    ${WAF_CTX}:`,
            "      headers:",
            "        customRequestHeaders:",
            `          X-Polaris-Waf: "${encodeGuardRule({ deny, presets, rules, requireLogin: false, browserIntegrity, sqlInjectionProtection, xssProtection, protections, dashboard: true })}"`,
            `    ${WAF_GUARD}:`,
            "      forwardAuth:",
            `        address: "${guardUrl()}/authz"`
        );
    }
    const httpsMiddlewares =
        middlewares.length > 0 ? [`      middlewares: [${middlewares.join(", ")}]`] : [];
    // The allowlist still applies to the :80 router; the guard does not, since that
    // router only redirects and the canonical https URL is where a request is judged.
    const httpMiddlewares = [allow.length > 0 ? `${ROUTER}-allow` : null, REDIRECT].filter(
        (name): name is string => name !== null
    );

    // The public-address routers of docker-compose.yml (`polaris-web-ip-open`, 11)
    // matched again one step higher and sent to the domain, which has the real
    // certificate: a domain closes the bare address unless it is kept
    // (lib/public-ip-access.ts). Private addresses are not touched - their router
    // matches no cookie and no setup path, and the allow list still guards it.
    const closed = options.keepPublicIp
        ? []
        : [
              `    ${ROUTER}-ip-closed:`,
              `      rule: "${PUBLIC_IP_OPEN_RULE}"`,
              "      entryPoints: [websecure]",
              `      priority: ${PUBLIC_IP_CLOSED_PRIORITY}`,
              `      service: ${ROUTER}`,
              `      middlewares: [${ROUTER}-to-domain]`,
              "      tls: {}",
              `    ${ROUTER}-ip-closed-http:`,
              `      rule: "${PUBLIC_IP_OPEN_RULE}"`,
              "      entryPoints: [web]",
              `      priority: ${PUBLIC_IP_CLOSED_PRIORITY}`,
              `      service: ${ROUTER}`,
              `      middlewares: [${ROUTER}-to-domain]`
          ];
    if (closed.length > 0) {
        definitions.push(
            `    ${ROUTER}-to-domain:`,
            "      redirectRegex:",
            '        regex: "^https?://[^/]+/.*$"',
            `        replacement: "https://${hosts[0]}/"`,
            "        permanent: false"
        );
    }

    return [
        "http:",
        "  routers:",
        ...closed,
        `    ${ROUTER}:`,
        `      rule: "${rule}"`,
        "      entryPoints: [websecure]",
        `      priority: ${PRIORITY}`,
        `      service: ${ROUTER}`,
        ...httpsMiddlewares,
        "      tls:",
        "        certResolver: letsencrypt",
        `    ${ROUTER}-http:`,
        `      rule: "${rule}"`,
        "      entryPoints: [web]",
        `      priority: ${PRIORITY}`,
        `      service: ${ROUTER}`,
        `      middlewares: [${httpMiddlewares.join(", ")}]`,
        "  services:",
        `    ${ROUTER}:`,
        "      loadBalancer:",
        "        servers:",
        `          - url: "${dashboardOrigin()}"`,
        "  middlewares:",
        ...definitions,
        ""
    ].join("\n");
}

/** The firewall rule for the dashboard's own ingress, as the renderer needs it. */
export interface DashboardWaf {
    readonly allow?: readonly string[];
    readonly deny?: readonly string[];
    /** Managed rule-pack ids, expanded by the guard rather than sent expanded. */
    readonly presets?: readonly string[];
    readonly rules?: readonly WafCustomRule[];
    /** Refuse requests whose headers do not hold together as a browser's. */
    readonly browserIntegrity?: boolean;
    /** Refuse requests whose URL carries a SQL injection payload. */
    readonly sqlInjectionProtection?: boolean;
    /** Refuse requests whose URL carries a cross-site scripting payload. */
    readonly xssProtection?: boolean;
    readonly protections?: WafProtections;
}

/**
 * Every public hostname the dashboard answers on: the configured app domain, the
 * sharing domain (share links and drop points are served by the dashboard itself, so
 * a route it lacks is a link that 404s), any extra domains an operator added, and the
 * Polaris zone from the guided setup, and the Polaris Cloud name while the instance
 * is linked to it.
 *
 * The zone is included on its own account rather than waiting for the setup to move
 * the app domain onto it: that move only happens once the zone has been seen answering
 * here, which it cannot do until the edge serves it.
 */
export async function dashboardHosts(): Promise<string[]> {
    const [app, sharing, extra, zone, cloud] = await Promise.all([
        getSetting("domain.app"),
        getSetting("domain.sharing"),
        getSetting("domain.extra"),
        polarisZoneHost(),
        activeCloudHostname()
    ]);
    const hosts = [app, sharing, ...parseExtra(extra), zone, cloud]
        .map(publicHostname)
        .filter((host): host is string => host !== null);
    return [...new Set(hosts)];
}

/** The extra-domain list as stored by domain-service. Read here rather than imported
 *  from there, which imports this module for the edge sync. */
function parseExtra(raw: string | null): string[] {
    if (!raw) return [];
    try {
        const parsed: unknown = JSON.parse(raw);
        return Array.isArray(parsed)
            ? parsed.filter((value): value is string => typeof value === "string")
            : [];
    } catch {
        return [];
    }
}

/**
 * Publish the dashboard's public hostnames to the edge. Idempotent, and best-effort in
 * the same way the local CA is: the dashboard is reachable on its local names either
 * way, so a dynamic directory that is missing (a dev run outside compose) must not turn
 * saving a domain into an error.
 *
 * @returns whether the edge was written. False is not an error to report - the caller
 *   that saved a domain has nothing to do about it - but it is what lets startup try
 *   again, and startup is where it matters: the call server's route goes out with this
 *   one, and it is the only way a browser reaches the media server at all.
 */
export async function syncDashboardRoute(): Promise<boolean> {
    try {
        // Both reads, then one write. A failure to read the firewall rule is not
        // caught into a permissive default: writing the route without it would
        // republish the dashboard with its restrictions quietly removed, so the file
        // is left as it is and the error is reported instead.
        const access = await import("./public-ip-access");
        const [hosts, waf, kept, policy] = await Promise.all([
            dashboardHosts(),
            resolvePolarisWaf(),
            access.publicIpKept(),
            access.publicIpPolicy()
        ]);
        // An open or rules policy keeps the address open beside a domain too: the
        // administrator chose who it answers to, so the domain does not close it.
        const keepPublicIp = kept || policy.mode !== "link";
        // One scope, so at most one allowlist - Polaris's own rule has no parent to
        // narrow it further.
        const rule = {
            allow: waf.allowLists[0] ?? [],
            deny: waf.deny,
            presets: waf.presets,
            rules: waf.rules,
            browserIntegrity: waf.browserIntegrity,
            sqlInjectionProtection: waf.sqlInjectionProtection,
            xssProtection: waf.xssProtection,
            protections: waf.protections
        };
        await writeDynamicFile(FILE, renderDashboardConfig(hosts, rule, { keepPublicIp }));
        // The public address's own routes (the apps' header, an open or rules
        // policy), republished on the same occasions so a domain that closes the
        // address closes them too. Best-effort: it is not this route's failure.
        await access
            .syncPublicIpRoute(hosts.length > 0)
            .catch((error: unknown) =>
                console.error(
                    "polaris: publishing the public address route failed:",
                    error instanceof Error ? error.message : error
                )
            );
        // The call server's path rides on these same hostnames and carries the same
        // allowlist, so it is rewritten here rather than at each of the half-dozen
        // places a domain or a firewall rule changes - one of which would eventually
        // be added without the other and leave the path open on a locked-down
        // instance. Imported here rather than at the top: that module reads this
        // one's hostnames.
        const { syncCallServerRoute } = await import("./chat/call-edge");
        // The Tailscale name's route is republished on the same occasions - startup
        // above all - so a dynamic directory that lost it gets it back without the
        // operator opening the card. Best-effort: it is not this route's failure.
        await import("./tailscale/tailscale-service")
            .then((module) => module.syncTailscaleRoute())
            .catch(() => undefined);
        // The LAN address's name under this domain rides on the same occasions, so a
        // wildcard that arrives, or a domain that changes, reaches it without a step.
        await import("./lan-hostname")
            .then((module) => module.syncLanHostname(dashboardOrigin()))
            .catch(() => undefined);
        // The developer API's own hostname, which carries the same firewall rule
        // and has to come back on the same occasions this one does.
        await import("./api-host-edge")
            .then((module) => module.syncApiHostRoute())
            .catch(() => undefined);
        // Access points' informs on port 80: written on every occasion, so an
        // install that predates it gets it with the update and keeps it.
        await import("./router/equipment/inform/edge")
            .then((module) => module.syncInformRoute(dashboardOrigin()))
            .catch(() => undefined);
        // The address a TV fetches a cast from, on port 80 like the informs.
        await import("./cast/cast-edge")
            .then((module) => module.syncCastRoute(dashboardOrigin()))
            .catch(() => undefined);
        // The captive portal's login page on guest networks, on the same occasions.
        await import("./router/portal/edge")
            .then((module) => module.syncPortalRoute(dashboardOrigin()))
            .catch(() => undefined);
        // The `.local` name the responder won, when it is not the one the compose
        // labels carry (a second Polaris on the network takes `polaris-2.local`).
        await import("./local-name")
            .then((module) => module.syncLocalNameRoute(dashboardOrigin()))
            .catch(() => undefined);
        // Its answer is this function's answer: a dashboard route written beside a
        // missing call route is an edge that serves every page and no call.
        return await syncCallServerRoute();
    } catch (error) {
        console.error(
            "polaris: publishing the dashboard route failed:",
            error instanceof Error ? error.message : error
        );
        return false;
    }
}
