/**
 * The edge routes of protected sites: each one an `AppRoute` the same renderer that
 * writes every deployed service's routes turns into routers, so a site is held to the
 * exact rules, bans, WAF packs, rate limits and bot check a service is - one engine,
 * one set of middlewares, one file (`polaris-apps.yml`) written through
 * `writeDynamicFile`. The id is prefixed `site-`, which the router name inherits
 * (`polaris-app-site-<id>`) and every sweep that matches `polaris-app-` already covers.
 */

import { prisma } from "@polaris/db";
import { parseAppEdgeConfig, type ResolvedWaf } from "@polaris/core";
import type { AppRoute } from "@/lib/deploy/router";
import { reachable } from "@/lib/safe-fetch";
import { resolveSiteWafBatch } from "@/lib/waf-service";
import { challengeActive } from "@/lib/deploy/edge-state";
import { tunnelDial } from "./site-connector";
import { SITE_ROUTE_PREFIX, MIN_TLS_VERSIONS, normalizeOrigin, siteProgress, type MinTls, type TlsMode } from "./protected-site";

export { SITE_ROUTE_PREFIX };

/** What a site's route is built from. */
export interface RoutableSite {
    readonly id: string;
    readonly hostname: string;
    readonly originUrl: string;
    readonly tlsMode: string;
    readonly minTls: string;
    readonly mode: string;
    readonly enabled: boolean;
    /** Tunnel mode: the share whose public end the edge dials, and when its connector
     *  was first seen. */
    readonly shareId?: string | null;
    readonly connectorOkAt?: Date | null;
    readonly edgeConfig: string | null;
    readonly dnsOkAt: Date | null;
    readonly certOkAt: Date | null;
    readonly originOkAt: Date | null;
    readonly liveAt: Date | null;
}

/** The parts of the resolved rule a route carries; the rest is deliberate: framing
 *  headers and email obfuscation rewrite a foreign site's responses, which a site its
 *  owner did not deploy here has not asked for. */
export interface SiteRouteContext {
    readonly rule: ResolvedWaf;
    readonly loginUrl: string;
    readonly loginKeys: AppRoute["loginKeys"];
    readonly challenge: boolean;
}

function asMinTls(value: string): MinTls {
    return (MIN_TLS_VERSIONS as readonly string[]).includes(value) ? (value as MinTls) : "1.2";
}

/**
 * One site's route, or null when it must not be routed: switched off, its name not yet
 * seen resolving here (no certificate is ordered for a name pointing elsewhere), or an
 * origin that is not a usable address. Pure.
 */
export function siteRoute(site: RoutableSite, context: SiteRouteContext): AppRoute | null {
    const progress = siteProgress(site);
    if (!progress.routed) return null;
    const origin = normalizeOrigin(site.originUrl);
    if (!origin) return null;
    // A tunnel is dialed at its public end - a container on the proxy network - and
    // never at the origin, whose address may be private and is not Polaris's to dial.
    const tunnel = site.mode === "tunnel";
    if (tunnel && !site.shareId) return null;
    const dial = tunnel ? tunnelDial(site.shareId!) : null;
    // The origin's certificate cannot be matched to a name the edge does not dial.
    const tlsMode = (tunnel && site.tlsMode === "strict" ? "full" : site.tlsMode) as TlsMode;
    const edge = parseAppEdgeConfig(site.edgeConfig);
    const { rule } = context;
    return {
        id: `${SITE_ROUTE_PREFIX}${site.id}`,
        hostname: site.hostname,
        appHostnames: [site.hostname],
        edge,
        challenge: context.challenge,
        certResolver: "le",
        dialHost: dial
            ? dial.host
            : origin.host.includes(":")
              ? `[${origin.host.replace(/^\[|\]$/g, "")}]`
              : origin.host,
        dialPort: dial ? dial.port : origin.port,
        origin: {
            scheme: tlsMode === "flexible" ? "http" : "https",
            verify: tlsMode === "strict",
            minTls: asMinTls(site.minTls)
        },
        allowLists: rule.allowLists,
        deny: rule.deny,
        presets: rule.presets,
        rules: rule.rules,
        requireLogin: rule.requireLogin,
        loginUrl: context.loginUrl,
        loginAllowLists: rule.loginAllowLists,
        loginDeny: rule.loginDeny,
        browserIntegrity: rule.browserIntegrity,
        sqlInjectionProtection: rule.sqlInjectionProtection,
        xssProtection: rule.xssProtection,
        protections: rule.protections,
        clientCertScopes: rule.clientCertScopes,
        endpointScopes: rule.endpointScopes,
        loginKeys: context.loginKeys
    };
}

/**
 * Every protected site's route, for the sync that writes the edge file.
 *
 * An origin that now resolves to a private address is left out: the name was public
 * when it was added, and this is Polaris dialing it from inside the network, so a
 * record changed to point at the LAN must not turn the edge into a way in. The same
 * check runs at creation and on the origin test; this is the one that cannot be raced.
 * A failure to read never costs the deployed services their routes - the caller catches.
 */
export async function loadSiteRoutes(
    appBaseUrl: () => Promise<string>,
    loginKeys: () => Promise<AppRoute["loginKeys"]>,
    flooded: ReadonlyMap<string, number>
): Promise<AppRoute[]> {
    const sites = await prisma.protectedSite.findMany({ where: { enabled: true, dnsOkAt: { not: null } } });
    if (sites.length === 0) return [];
    const [waf, loginUrl, keys] = await Promise.all([
        resolveSiteWafBatch(sites.map((site) => site.id)),
        appBaseUrl(),
        loginKeys()
    ]);
    const routes: AppRoute[] = [];
    for (const site of sites) {
        const origin = normalizeOrigin(site.originUrl);
        if (!origin) continue;
        // A tunnel origin is reached from the other end: there is nothing here to vet.
        if (site.mode !== "tunnel" && !(await reachable(origin.host))) continue;
        const rule = waf.get(site.id);
        if (!rule) continue;
        const challenge = await challengeActive(
            site.id,
            parseAppEdgeConfig(site.edgeConfig).challenge,
            flooded
        );
        const route = siteRoute(site, { rule, loginUrl, loginKeys: keys, challenge });
        if (route) routes.push(route);
    }
    return routes;
}
