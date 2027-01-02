/**
 * Modular edge router. Each connected server has its own edge (Traefik), and this
 * is the seam that writes an edge's dynamic routing config. A `LocalRouter` writes
 * the Polaris host's own edge (the shared `/dynamic` volume the local Traefik
 * watches); a future `RemoteRouter` will push the same config to a remote server's
 * edge over SSH. Keeping the request path on the server that runs the app is what
 * stops the control plane from becoming a single point of failure - see the deploy
 * topology notes.
 *
 * The WAF materializes here too. An IP allowlist becomes native Traefik
 * `ipAllowList` middlewares (one per scope, chained so they AND). A denylist or a
 * require-login rule becomes two chained middlewares: a `headers` middleware that
 * stamps the route's rule onto an `X-Polaris-Waf` request header (Traefik sets it,
 * so a client cannot forge it), and a shared `forwardAuth` middleware that lets the
 * co-located `polaris-edge-guard` read that header and decide. The guard is
 * therefore stateless - all rule state lives in the edge config itself - so the WAF
 * keeps enforcing when Polaris is down, on both the local and remote edges.
 */

import { STICKY_COOKIE } from "@polaris/deploy";
import { writeDynamicFile } from "@/lib/traefik-dynamic";
import { encodeGuardRule, signEdgeOrigin } from "@polaris/core/waf";
import {
    NO_ROUTES_FILE,
    wafProtectionsNeedGuard,
    wafProtectionsNeedProxy,
    type WafProtections
} from "@polaris/core";
import * as exposure from "@/lib/deploy/exposure-deny";
import type {
    AppEdgeConfig,
    GuardMaintenance,
    GuardPassword,
    WafCustomRule,
    WafFrameRule,
    WafPrincipalGrant
} from "@polaris/core";
import {
    declaresFraming,
    downPagePath,
    fallbackFrameHeaders,
    isWildcardHostname,
    normalizeDeployHostname,
    securityHeaderMap,
    VACANT_ASLEEP_PATH,
    VACANT_DOWN_PATH,
    VACANT_HEADER,
    VACANT_HEADER_VALUE,
    VACANT_PATH
} from "@polaris/core";

/** One app hostname to route, with the origin the edge should dial. */
export interface AppRoute {
    /** Stable id (the Domain row id) used to name the router/service. */
    readonly id: string;
    /** The name it answers on. `*.example.com` answers every one-label name under
     *  the base, and loses to any exact hostname another route holds there. */
    readonly hostname: string;
    /** Only requests under this path prefix; absent answers the whole hostname. */
    readonly pathPrefix?: string;
    /** Every hostname the same service answers on, so a www/apex redirect is only
     *  written when the name it sends visitors to is actually routed. */
    readonly appHostnames?: readonly string[];
    /** Rate limits, concurrency, security headers, redirects and rewrites. */
    readonly edge?: AppEdgeConfig;
    /** Whether visitors must pass the browser challenge right now - the service's own
     *  "on", or "auto" while the flood check has it marked. Resolved by the caller,
     *  because "auto" depends on what the edge log says this minute. */
    readonly challenge?: boolean;
    /** Off the air on purpose, with the page its visitors get. */
    readonly maintenance?: GuardMaintenance;
    /** Asked of every visitor on this address before the app is reached. */
    readonly password?: GuardPassword;
    /** "le" (Let's Encrypt), "none" (plain HTTP, TLS handled upstream), or the
     *  edge's default cert for anything else (a LAN/internal name). */
    readonly certResolver: string;
    /** Host the edge dials for this app's published port. */
    readonly dialHost: string;
    readonly dialPort: number;
    /**
     * Set only on a protected site, whose upstream is a foreign origin rather than a
     * deployed service: the scheme it is dialed with, whether its certificate is
     * verified, and the oldest TLS version a visitor may use. `dialHost` and
     * `dialPort` then name the origin itself.
     */
    readonly origin?: SiteOriginRoute;
    /** Every copy's name, when the service runs more than one: each is dialed on
     *  `dialPort` and the edge balances between them. Absent for a single copy. */
    readonly dialHosts?: readonly string[];
    /** An entry already in that edge, written by the server itself, which holds the
     *  copies there are. Then none of the above is written. */
    readonly servedBy?: string;
    /** Stopped for being idle: a request is answered with the page saying it is
     *  waking up, and is what wakes it. */
    readonly asleep?: boolean;
    /** Keep each visitor on the copy that answered them first. */
    readonly sticky?: boolean;
    /** Asked of every copy every few seconds; one that stops answering it is left
     *  out until it answers again. Only with more than one copy to fall back on. */
    readonly healthPath?: string;
    /** A share of the traffic sent to a kept release instead of the current one,
     *  each visitor staying on whichever version answered them first. */
    readonly canary?: { readonly upstream: string; readonly percent: number };
    /** WAF IP allowlists (one per configured scope). A request must satisfy every
     *  list, so each becomes a chained `ipAllowList` middleware. Empty/omitted =
     *  no allowlist restriction. */
    readonly allowLists?: readonly (readonly string[])[];
    /** WAF denylist / custom rules / require-login: when any is set, the route gets
     *  the header + forwardAuth guard middlewares carrying this rule to the edge
     *  guard. */
    readonly deny?: readonly string[];
    /** Managed rule-pack ids, expanded by the guard rather than sent expanded. */
    readonly presets?: readonly string[];
    readonly rules?: readonly WafCustomRule[];
    readonly requireLogin?: boolean;
    /** Where the guard sends a visitor to sign in - the address Polaris is reachable at
     *  from wherever the visitor is, which is a setting rather than something either
     *  edge can work out for itself. */
    readonly loginUrl?: string;
    /** One principal list per scope that named who its login admits; a visitor must
     *  satisfy every one. Empty means any account, so it changes nothing on its own. */
    readonly loginAllowLists?: readonly (readonly WafPrincipalGrant[])[];
    /** Principals refused whatever admits them, unioned across scopes. */
    readonly loginDeny?: readonly WafPrincipalGrant[];
    /** Refuse requests whose headers do not hold together as a browser's. Needs the
     *  guard, like the denylist and the custom rules. */
    readonly browserIntegrity?: boolean;
    /** Refuse requests whose URL carries a SQL injection payload, and the same for a
     *  cross-site scripting one. Both need the guard, and both are on by default - so
     *  in practice they are what puts the guard in front of a route that has no other
     *  rule on it. */
    readonly sqlInjectionProtection?: boolean;
    readonly xssProtection?: boolean;
    /** Limits, crawler policies, image protection and the rest. Those that read a body or
     *  change a page need the guard's proxy, like the email rewrite below. */
    readonly protections?: WafProtections;
    /** The scopes whose client certificates open it, when one is asked for. */
    readonly clientCertScopes?: readonly string[];
    /** The scopes that list its addresses. */
    readonly endpointScopes?: readonly string[];
    /** Rewrite email addresses in served HTML. Carried to the guard for completeness
     *  but does NOT on its own put the guard in front of the route: forwardAuth never
     *  sees a response, so this one is applied by the guard's proxy mode instead. */
    readonly emailObfuscation?: boolean;
    /**
     * Who may frame the route besides the site itself; absent when framing protection
     * is off for it. Applied by the guard's proxy where the route goes through it -
     * merged with whatever the app sent - and otherwise as the one header that is safe
     * to set without seeing the app's response (`fallbackFrameHeaders`).
     */
    readonly frameAncestors?: readonly string[];
    /** Framing decided per request on top of `frameAncestors` (see `decideFraming`).
     *  Only the guard's proxy can apply it, so it is carried only where the route goes
     *  through it; the fallback header cannot vary per request. */
    readonly frameRules?: readonly WafFrameRule[];
    /** The public keys a login token for this route must be signed with (see
     *  `GuardRule.keys`). Only written into a rule that requires a login. */
    readonly loginKeys?: readonly string[];
    /** The oldest a login token for this route may be (see `GuardRule.loginMaxAge`). */
    readonly loginMaxAge?: number;
}

/** How a protected site's origin is dialed and how its visitors are held to TLS. */
export interface SiteOriginRoute {
    readonly scheme: "http" | "https";
    /** Verify the origin's certificate against the system roots ("strict"). */
    readonly verify: boolean;
    readonly minTls: "1.0" | "1.1" | "1.2" | "1.3";
}

/** The Traefik TLS option that holds visitors to a minimum version. */
export function siteTlsOptionName(minTls: SiteOriginRoute["minTls"]): string {
    return `polaris-site-tls${minTls.replace(".", "")}`;
}

/** The Traefik servers transport an origin is dialed through, or null for plain HTTP. */
export function siteTransportName(origin: SiteOriginRoute): string | null {
    if (origin.scheme === "http") return null;
    return origin.verify ? "polaris-site-strict" : "polaris-site-full";
}

/**
 * The servers transport a route is dialed through: its origin's TLS, and how long
 * the service may take to begin answering. Null is the edge's own, with no limit.
 * One per distinct pair rather than one per service, so connections are shared.
 */
function transportOf(route: AppRoute): { name: string; body: string } | null {
    const site = route.origin ? siteTransportName(route.origin) : null;
    const seconds = route.edge?.balancing.answerSeconds ?? null;
    if (seconds === null) {
        if (!site) return null;
        return { name: site, body: `      insecureSkipVerify: ${site === "polaris-site-full"}` };
    }
    return {
        name: `${site ?? "polaris"}-answer-${seconds}s`,
        body: [
            `      insecureSkipVerify: ${site === "polaris-site-full"}`,
            "      forwardingTimeouts:",
            "        dialTimeout: 30s",
            `        responseHeaderTimeout: ${seconds}s`,
            "        idleConnTimeout: 90s"
        ].join("\n")
    };
}

/** Clears whatever certificate a visitor claims to hold, then writes the one their
 *  device proved, for the guard to look up. */
const CLIENT_CERT_CLEAR = "polaris-client-cert-clear";
const CLIENT_CERT_PASS = "polaris-client-cert-pass";

/** The Traefik TLS option that asks a device for a certificate. Asked rather than
 *  demanded, so a visitor without one gets a page that says so. */
function clientCertOption(minTls: SiteOriginRoute["minTls"]): string {
    return `polaris-client-cert${minTls.replace(".", "")}`;
}

const TLS_VERSION: Record<SiteOriginRoute["minTls"], string> = {
    "1.0": "VersionTLS10",
    "1.1": "VersionTLS11",
    "1.2": "VersionTLS12",
    "1.3": "VersionTLS13"
};

/** An edge that can be told the full set of app routes it should serve. */
export interface Router {
    /** Replace this edge's app routes with exactly `routes` (idempotent). */
    sync(routes: readonly AppRoute[]): Promise<void>;
}

/** Base URL of the co-located edge guard Traefik forwards auth checks to. */
export function guardUrl(): string {
    return process.env.POLARIS_EDGE_GUARD_URL ?? "http://polaris-edge-guard:8080";
}

/** True if this route needs the forwardAuth guard (has a denylist, custom rules, or
 *  requires login). An allowlist alone does not: Traefik enforces that natively. */
function needsGuard(route: AppRoute): boolean {
    return (
        (route.deny?.length ?? 0) > 0 ||
        (route.presets?.length ?? 0) > 0 ||
        (route.rules?.length ?? 0) > 0 ||
        route.requireLogin === true ||
        route.browserIntegrity === true ||
        route.sqlInjectionProtection === true ||
        route.xssProtection === true ||
        wafProtectionsNeedGuard(route.protections) ||
        route.challenge === true ||
        route.maintenance !== undefined ||
        route.password !== undefined
    );
}

/** Base URL of the guard's proxy listener, which is the upstream for a route whose
 *  response gets rewritten. Same container as the forwardAuth guard, second port. */
function guardProxyUrl(): string {
    return process.env.POLARIS_EDGE_PROXY_URL ?? "http://polaris-edge-guard:8081";
}

/** How long a reachability answer is reused for. A sync runs on every deploy, domain
 *  change and firewall edit, and the answer only changes when the sidecar restarts. */
const PROXY_PROBE_TTL_MS = 30_000;
const PROXY_PROBE_TIMEOUT_MS = 2000;

let proxyProbe: { at: number; reachable: boolean } | null = null;
let vacantProbe: { at: number; upstream: string } | null = null;

/**
 * Whether the guard's proxy listener is actually answering.
 *
 * Asked before a route is pointed at it, because the guard is a separate container on
 * its own release cadence: one older than the control plane has the forwardAuth server
 * and not the proxy, and writing an upstream nothing listens on turns every obfuscated
 * route into a 502 with a healthy app behind it. The alternative - assume it is there -
 * is what took `storefront.plr.example.com` down while its container served fine on the
 * host port.
 *
 * `/health` is the proxy's own endpoint and needs no signed origin, so a 200 means the
 * listener is up AND is this proxy rather than something else that grabbed the port.
 */
export async function guardProxyReachable(now: number = Date.now()): Promise<boolean> {
    if (proxyProbe && now - proxyProbe.at < PROXY_PROBE_TTL_MS) return proxyProbe.reachable;
    let reachable = false;
    try {
        const response = await fetch(`${guardProxyUrl()}/health`, {
            signal: AbortSignal.timeout(PROXY_PROBE_TIMEOUT_MS)
        });
        reachable = response.ok;
    } catch {
        reachable = false;
    }
    proxyProbe = { at: now, reachable };
    return reachable;
}

/**
 * Whether the guard can serve the page for a name with nothing behind it.
 *
 * Asked separately from `guardProxyReachable`, and asked by fetching the page itself
 * rather than `/health`: a guard old enough to have the proxy listener but not this
 * path answers there with its generic `Bad gateway`, and pointing an app's error page
 * at that would turn a stopped container into a worse error than the 502 it had. The
 * response header is what a guard that really does serve the page replies with.
 */
export async function guardVacantReachable(now: number = Date.now()): Promise<boolean> {
    return (await guardVacantUpstream(now)) !== null;
}

/** Whether `base` answers the page with the header only a guard that serves it sends. */
async function servesVacant(base: string): Promise<boolean> {
    try {
        const response = await fetch(`${base}${VACANT_PATH}`, {
            signal: AbortSignal.timeout(PROXY_PROBE_TIMEOUT_MS)
        });
        return response.headers.get(VACANT_HEADER) === VACANT_HEADER_VALUE;
    } catch {
        return false;
    }
}

/**
 * Where the edge should fetch the page from, or null when no listener of the guard
 * serves it.
 *
 * The forwardAuth listener first. An app's error page is a sub-request Traefik makes
 * with the headers of the original request - including the signed origin a proxied
 * route's later middlewares stamped onto it - and the proxy listener reads a request
 * carrying one as app traffic: it dialed the stopped app again and answered with its
 * own `Bad gateway`. The forwardAuth listener never carries a visitor's path, so it
 * serves the page whatever headers came with it. A guard older than that serves the
 * page on the proxy only, which still covers every name nothing claims and every route
 * that is not proxied.
 */
export async function guardVacantUpstream(now: number = Date.now()): Promise<string | null> {
    if (vacantProbe && now - vacantProbe.at < PROXY_PROBE_TTL_MS) return vacantProbe.upstream;
    const upstream = (await servesVacant(guardUrl()))
        ? guardUrl()
        : (await servesVacant(guardProxyUrl()))
          ? guardProxyUrl()
          : null;
    // Only a yes is remembered. The sidecar and this process start together with nothing
    // sequencing them, so the first probe after a host reboot can be a no that means
    // "not up yet" rather than "too old to serve it" - and caching that would leave the
    // next sync a few seconds later believing it too. A no is cheap to ask again;
    // remembering it is what turns a startup race into a feature that is silently off
    // until someone happens to edit a domain. A yes from the proxy alone is not kept
    // either, so a guard updated to serve it on the other listener is picked up.
    vacantProbe = upstream === guardUrl() ? { at: now, upstream } : null;
    return upstream;
}

const featureProbes = new Map<string, { at: number; supported: boolean }>();

/**
 * Whether the guard on this machine enforces the browser challenge.
 *
 * A guard older than the challenge decodes the flag and does nothing with it, so a
 * service set to challenge would be served as if it were not - with nothing anywhere
 * saying so. The guard names what it can do on its own health endpoint; asked there,
 * and only a yes is remembered, for the same startup race as the vacant page.
 */
export async function guardSupportsChallenge(now: number = Date.now()): Promise<boolean> {
    return guardSupportsFeature("challenge", now);
}

/** Whether the guard on this machine names `feature` on its health endpoint - the
 *  general form of the challenge probe above, with the same startup-race rule. */
export async function guardSupportsFeature(
    feature: string,
    now: number = Date.now()
): Promise<boolean> {
    const cached = featureProbes.get(feature);
    if (cached && now - cached.at < PROXY_PROBE_TTL_MS) return cached.supported;
    let supported = false;
    try {
        const response = await fetch(`${guardUrl()}/health`, {
            signal: AbortSignal.timeout(PROXY_PROBE_TIMEOUT_MS)
        });
        supported = (response.headers.get("x-polaris-guard-features") ?? "")
            .split(",")
            .map((feature) => feature.trim())
            .includes(feature);
    } catch {
        supported = false;
    }
    if (supported) featureProbes.set(feature, { at: now, supported });
    else featureProbes.delete(feature);
    return supported;
}

/** Options a render needs that it cannot work out on its own (they take IO). */
export interface RenderOptions {
    /** Whether the guard's proxy listener is answering. False routes every obfuscated
     *  route direct instead, unobfuscated but serving. */
    readonly proxyAvailable?: boolean;
    /** The zones whose unclaimed names get the "nothing is running here" page
     *  (`plr.example.com`). Empty leaves them to the edge's own bare 404. */
    readonly vacantZones?: readonly string[];
    /** Whether the guard serves that page. False writes none of it, so a stale sidecar
     *  keeps today's behavior rather than being pointed at a path it does not have. */
    readonly vacantAvailable?: boolean;
    /** The guard listener that serves it (see `guardVacantUpstream`). The proxy
     *  listener when not given, which every guard that serves the page has. */
    readonly vacantUpstream?: string;
    /** Vacant zones a trusted certificate covers: their plain HTTP redirects onto https
     *  rather than serving the page. */
    readonly vacantSecureZones?: readonly string[];
    /**
     * An explicit rank for every app router, or nothing to leave Traefik ranking
     * them by the length of their rule.
     *
     * Set on a remote server's edge and nowhere else. There, a deployed container
     * already declares the same hostname through its own labels - that is what
     * routes a service the moment it starts, with nothing to push - and two
     * routers holding the same rule at the same rank is a tie Traefik resolves by
     * complaining in its log and picking one of them. The pushed route is the one
     * Polaris keeps current, so it says out loud that it wins; the label route
     * stays as what serves the site when nothing has been pushed at all.
     */
    readonly routePriority?: number;
    /** Whether the guard's proxy merges framing protection into a response. False (a
     *  guard older than that) leaves a route on the blind fallback header instead of
     *  sending it through a proxy that would do nothing to it. */
    readonly frameAvailable?: boolean;
    /** Whether the guard writes a service's own words on the page for one that is
     *  down. False leaves the page every other service has. */
    readonly wordsAvailable?: boolean;
    /** The authority client certificates are issued by (PEM). Without it no device is
     *  asked for one, and a route that needs one stays closed. */
    readonly clientCa?: string;
}

/** The one compress middleware every proxied route shares. */
const EDGE_COMPRESS = "polaris-edge-compress";

/**
 * Whether this route's response is served through the guard rather than straight from
 * the app.
 *
 * Only email obfuscation needs it, and only when there is a secret to sign the upstream
 * with and a proxy listening to receive it. Either missing means the guard could not
 * serve the request even if we pointed at it, so the route goes direct and simply does
 * not get obfuscated - losing a cosmetic rewrite is the right failure here, taking the
 * route down is not.
 */
function proxied(route: AppRoute, options: RenderOptions): boolean {
    // The guard's proxy dials a plain deployed origin; a protected site's origin is
    // foreign, may be HTTPS and is dialed by the edge with its own transport.
    if (route.origin) return false;
    return (
        (route.emailObfuscation === true ||
            wafProtectionsNeedProxy(route.protections) ||
            framedByGuard(route, options)) &&
        // The guard's proxy dials the one origin its header names, so a service with
        // several copies is balanced here instead - and goes unobfuscated.
        (route.dialHosts?.length ?? 0) <= 1 &&
        route.canary === undefined &&
        (process.env.POLARIS_AUTH_SECRET ?? "") !== "" &&
        options.proxyAvailable !== false
    );
}

/**
 * Whether framing protection is the guard's to apply on this route: it is on, and the
 * guard's proxy knows how. The proxy can merge with the app's own headers, which the
 * fallback cannot - see `protectFrameHeaders`.
 */
function framedByGuard(route: AppRoute, options: RenderOptions): boolean {
    return route.frameAncestors !== undefined && options.frameAvailable === true;
}

/** The middleware names to attach to a route's primary (app-serving) router, adding
 *  any middleware definitions they introduce to `defs`. */
function routeMiddlewares(
    route: AppRoute,
    name: string,
    defs: Map<string, string>,
    options: RenderOptions,
    chain: Pick<EdgeChain, "early" | "late"> = { early: [], late: [] }
): string[] {
    const names: string[] = [];
    if (route.clientCertScopes) {
        defs.set(
            CLIENT_CERT_CLEAR,
            `    ${CLIENT_CERT_CLEAR}:\n      headers:\n        customRequestHeaders:\n          X-Forwarded-Tls-Client-Cert: ""`
        );
        defs.set(
            CLIENT_CERT_PASS,
            `    ${CLIENT_CERT_PASS}:\n      passTLSClientCert:\n        pem: true`
        );
        names.push(CLIENT_CERT_CLEAR, CLIENT_CERT_PASS);
    }
    (route.allowLists ?? []).forEach((allow, index) => {
        if (allow.length === 0) return;
        const mw = `${name}-allow-${index}`;
        const ranges = allow.map((entry) => `"${entry}"`).join(", ");
        defs.set(mw, `    ${mw}:\n      ipAllowList:\n        sourceRange: [${ranges}]`);
        names.push(mw);
    });
    names.push(...chain.early);
    // The rule header is stamped whenever the guard will read it - either because
    // forwardAuth is about to ask it a question, or because the guard IS the upstream
    // and needs to know what to do to the response.
    const isProxied = proxied(route, options);
    if (needsGuard(route) || isProxied) {
        const ctx = `${name}-waf-ctx`;
        const rule = encodeGuardRule({
            deny: route.deny ?? [],
            requireLogin: route.requireLogin === true,
            loginUrl: route.loginUrl,
            loginAllowLists: route.loginAllowLists ?? [],
            loginDeny: route.loginDeny ?? [],
            keys: route.loginKeys,
            loginMaxAge: route.loginMaxAge,
            browserIntegrity: route.browserIntegrity === true,
            sqlInjectionProtection: route.sqlInjectionProtection === true,
            xssProtection: route.xssProtection === true,
            protections: route.protections,
            emailObfuscation: route.emailObfuscation === true,
            challenge: route.challenge === true,
            maintenance: route.maintenance,
            password: route.password,
            reserve: route.edge?.reserve?.hash,
            clientCert: route.clientCertScopes,
            endpointScopes: route.endpointScopes,
            // Only when this route really is the guard's to frame-protect: a route
            // the guard cannot merge for gets the fallback header instead.
            frameAncestors:
                isProxied && framedByGuard(route, options) ? route.frameAncestors : undefined,
            frameRules: isProxied && framedByGuard(route, options) ? route.frameRules : undefined,
            presets: route.presets ?? [],
            rules: route.rules ?? []
        });
        defs.set(
            ctx,
            `    ${ctx}:\n      headers:\n        customRequestHeaders:\n          X-Polaris-Waf: "${rule}"`
        );
        names.push(ctx);
        // A proxied route gets no forwardAuth: the proxy runs the same decision on the
        // same rule inline, so asking the guard a second time per request would be the
        // same answer for twice the work.
        if (needsGuard(route) && !isProxied) {
            defs.set(
                "polaris-waf-guard",
                `    polaris-waf-guard:\n      forwardAuth:\n        address: "${guardUrl()}/authz"`
            );
            names.push("polaris-waf-guard");
            // Read by now: the app is not handed what its own password is checked with.
            if (route.password || (route.requireLogin && route.edge?.reserve)) {
                const done = `${name}-waf-done`;
                defs.set(
                    done,
                    `    ${done}:\n      headers:\n        customRequestHeaders:\n          X-Polaris-Waf: ""`
                );
                names.push(done);
            }
        }
    }
    names.push(...chain.late);
    if (isProxied) {
        // The guard asks the app for `identity` so it can rewrite the HTML, which
        // leaves every response on the route - scripts, styles, JSON - traveling to
        // the browser uncompressed, several times its size. Compressed again here, on
        // the way out. A response that is already encoded is left alone, and an event
        // stream is excluded so it is never held back to fill a compression buffer.
        defs.set(
            EDGE_COMPRESS,
            `    ${EDGE_COMPRESS}:\n      compress:\n        excludedContentTypes: ["text/event-stream"]`
        );
        names.unshift(EDGE_COMPRESS);
        // Where the guard should forward to, signed so a client cannot point it
        // somewhere else. Traefik overwrites whatever value the client sent.
        const upstream = `${name}-origin`;
        const signed = signEdgeOrigin(
            `http://${route.dialHost}:${route.dialPort}`,
            process.env.POLARIS_AUTH_SECRET ?? ""
        );
        defs.set(
            upstream,
            `    ${upstream}:\n      headers:\n        customRequestHeaders:\n          X-Polaris-Origin: "${signed}"`
        );
        names.push(upstream);
    }
    return names;
}

/**
 * The rank an app router gets on the local edge, where nothing else states one.
 *
 * Stated rather than left to Traefik's rule-length ranking, which is the thing the
 * dashboard's own router was once silently outranking everything with. Below the path
 * routers with no host (100) and above the dashboard's catch-all (10) and the vacant
 * page (1), which is where every app hostname already landed by length.
 */
const APP_PRIORITY = 40;

/** The rank of one app router: a path under a hostname beats the hostname, and an
 *  exact hostname beats a wildcard over it. `bump` lifts a path-scoped rate limit
 *  router over the route it narrows. */
function rankOf(route: AppRoute, options: RenderOptions, bump = 0): number {
    const base = options.routePriority ?? APP_PRIORITY;
    return base + (route.pathPrefix ? 5 : 0) - (isWildcardHostname(route.hostname) ? 20 : 0) + bump;
}

/** A path prefix safe to write into a rule. Anything else drops the route rather
 *  than widening it to the whole hostname. */
const PATH_PREFIX = /^\/[A-Za-z0-9._~!$&'()*+,;=:@%/-]*$/;

/** A hostname as a matcher: `Host()` for a name, and a one-label regular expression
 *  for a wildcard, which is what a wildcard certificate covers. */
function hostMatcher(hostname: string): string {
    if (!isWildcardHostname(hostname)) return `Host(\`${hostname}\`)`;
    return `HostRegexp(\`^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?[.]${hostPattern(hostname.slice(2))}$\`)`;
}

/** The router rule for a route, optionally narrowed to a further path. */
function routeRule(route: AppRoute, hostname: string, extraPath?: string): string {
    return [
        hostMatcher(hostname),
        ...(route.pathPrefix ? [`PathPrefix(\`${route.pathPrefix}\`)`] : []),
        ...(extraPath ? [`PathPrefix(\`${extraPath}\`)`] : [])
    ].join(" && ");
}

/** A value written as a double-quoted YAML scalar. The backslash and the quote are
 *  the two characters that escape or end one; everything reaching here has already
 *  been refused control characters by its schema. */
function yamlQuote(value: string): string {
    return `"${value.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
}

/**
 * Where a rate limit or a concurrency cap counts a visitor.
 *
 * A route behind a tunnel or a proxy (served over plain HTTP here, `none`) only ever
 * sees that proxy connect, so counting by connection would put every visitor in one
 * bucket. There the visitor is the rightmost X-Forwarded-For entry - the one the proxy
 * appended, which the client cannot forge because it is written after whatever the
 * client sent. Everywhere else it is the connection itself.
 */
function sourceByIp(route: AppRoute, indent: string): string {
    const depth = route.certResolver === "none" ? 1 : 0;
    return `${indent}sourceCriterion:\n${indent}  ipStrategy:\n${indent}    depth: ${depth}`;
}

/**
 * The framing header a route gets when the guard is not merging it in: protection on,
 * not proxied for it, and nothing in the service's own header settings saying who may
 * frame it.
 */
function frameFallback(
    route: AppRoute,
    explicit: Readonly<Record<string, string>>,
    options: RenderOptions
): Record<string, string> {
    if (route.frameAncestors === undefined || declaresFraming(explicit)) return {};
    if (proxied(route, options) && framedByGuard(route, options)) return {};
    return fallbackFrameHeaders(route.frameAncestors);
}

/** A response-headers middleware named after the route, defined in `defs`. */
function headersMiddleware(
    name: string,
    headers: Readonly<Record<string, string>>,
    defs: Map<string, string>
): string {
    const mw = `${name}-headers`;
    const lines = Object.entries(headers)
        .map(([key, value]) => `          ${yamlQuote(key)}: ${yamlQuote(value)}`)
        .join("\n");
    defs.set(mw, `    ${mw}:\n      headers:\n        customResponseHeaders:\n${lines}`);
    return mw;
}

/** The edge middlewares a service asked for, by where they sit in the chain. */
interface EdgeChain {
    /** Before the guard, so a flood is counted and cut off before the guard is asked
     *  about any of it. */
    readonly early: string[];
    /** After the guard: the headers every answer carries, then the redirects and the
     *  rewrites. Headers go first so a redirect carries HSTS too; none of them wrap the
     *  guard, so its own pages are not given a CSP they would break under. */
    readonly late: string[];
    /** One extra middleware per path-scoped rate limit, with the path it narrows to. */
    readonly byPath: { readonly path: string; readonly middleware: string }[];
}

function edgeChain(
    route: AppRoute,
    name: string,
    defs: Map<string, string>,
    options: RenderOptions = {}
): EdgeChain {
    const chain: EdgeChain = { early: [], late: [], byPath: [] };
    const edge = route.edge;
    if (!edge) {
        const fallback = frameFallback(route, {}, options);
        if (Object.keys(fallback).length > 0)
            chain.late.push(headersMiddleware(name, fallback, defs));
        return chain;
    }

    edge.rateLimits.forEach((limit, index) => {
        const mw = `${name}-rate-${index}`;
        const source =
            limit.key === "header" && limit.header
                ? `        sourceCriterion:\n          requestHeaderName: ${yamlQuote(limit.header)}`
                : sourceByIp(route, "        ");
        defs.set(
            mw,
            `    ${mw}:\n      rateLimit:\n        average: ${limit.average}\n        period: ${limit.period}\n        burst: ${limit.burst}\n${source}`
        );
        if (limit.path) chain.byPath.push({ path: limit.path, middleware: mw });
        else chain.early.push(mw);
    });

    if (edge.concurrency > 0) {
        const mw = `${name}-inflight`;
        const source =
            edge.concurrencyScope === "service"
                ? "        sourceCriterion:\n          requestHost: true"
                : sourceByIp(route, "        ");
        defs.set(
            mw,
            `    ${mw}:\n      inFlightReq:\n        amount: ${edge.concurrency}\n${source}`
        );
        chain.early.push(mw);
    }

    const explicit = securityHeaderMap(edge.headers);
    // The service's own header settings come last so they win: an operator who wrote
    // an X-Frame-Options or a frame-ancestors there already chose, and the fallback is
    // not added on top of that choice at all.
    const headers = { ...frameFallback(route, explicit, options), ...explicit };
    if (Object.keys(headers).length > 0) chain.late.push(headersMiddleware(name, headers, defs));

    // A www/apex redirect is only written when the name it sends visitors to is one the
    // service answers on too - otherwise it is a redirect into a 404.
    const hostname = route.hostname;
    const siblings = new Set((route.appHostnames ?? []).map((host) => host.toLowerCase()));
    edge.redirects.forEach((redirect, index) => {
        const mw = `${name}-redirect-${index}`;
        let regex: string | null = null;
        let replacement: string | null = null;
        if (redirect.kind === "www-to-apex") {
            if (hostname.startsWith("www.") && siblings.has(hostname.slice(4))) {
                regex = "^(https?)://www\\.([^/:]+)(.*)$";
                replacement = "${1}://${2}${3}";
            }
        } else if (redirect.kind === "apex-to-www") {
            if (
                !hostname.startsWith("www.") &&
                !isWildcardHostname(hostname) &&
                siblings.has(`www.${hostname}`)
            ) {
                regex = "^(https?)://([^/:]+)(.*)$";
                replacement = "${1}://www.${2}${3}";
            }
        } else if (redirect.regex && redirect.replacement) {
            regex = redirect.regex;
            replacement = redirect.replacement;
        }
        if (regex === null || replacement === null) return;
        defs.set(
            mw,
            `    ${mw}:\n      redirectRegex:\n        regex: ${yamlQuote(regex)}\n        replacement: ${yamlQuote(replacement)}\n        permanent: ${redirect.permanent ? "true" : "false"}`
        );
        chain.late.push(mw);
    });

    edge.rewrites.forEach((rewrite, index) => {
        const mw = `${name}-rewrite-${index}`;
        if (rewrite.kind === "strip-prefix" && rewrite.prefix) {
            defs.set(
                mw,
                `    ${mw}:\n      stripPrefix:\n        prefixes: [${yamlQuote(rewrite.prefix)}]`
            );
        } else if (rewrite.kind === "add-prefix" && rewrite.prefix) {
            defs.set(
                mw,
                `    ${mw}:\n      addPrefix:\n        prefix: ${yamlQuote(rewrite.prefix)}`
            );
        } else if (rewrite.kind === "replace-path" && rewrite.regex && rewrite.replacement) {
            defs.set(
                mw,
                `    ${mw}:\n      replacePathRegex:\n        regex: ${yamlQuote(rewrite.regex)}\n        replacement: ${yamlQuote(rewrite.replacement)}`
            );
        } else {
            return;
        }
        chain.late.push(mw);
    });
    return chain;
}

/** The vacant page's router, service and middleware names. Shared by the catch-all and
 *  by every app route's error page, which are the same service reached two ways. */
const VACANT = "polaris-vacant";
const VACANT_ERRORS = `${VACANT}-errors`;
/** The same error page for an app that is asleep: it says the app is waking up. */
const VACANT_ASLEEP_ERRORS = `${VACANT}-asleep`;
const VACANT_REWRITE = `${VACANT}-rewrite`;
const VACANT_CTX = `${VACANT}-waf-ctx`;

/** A zone host as a regex fragment that matches it literally. Dots are the only
 *  metacharacter a hostname can contain, and `[.]` avoids a backslash - which YAML
 *  would read as an escape of its own inside the quoted rule. */
function hostPattern(zone: string): string {
    return zone.replace(/\./g, "[.]");
}

/** A zone host safe to write into the edge config. Anything else is dropped rather
 *  than escaped: a stored value that is not a hostname is a bug upstream, and the
 *  edge refusing to load its whole config over it would take every app down. */
function usableZone(zone: string): boolean {
    return /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/.test(zone);
}

/**
 * The routers that answer for a name in a deploy zone that no app claims.
 *
 * Priority 1 so it loses to every app router: Traefik otherwise ranks by rule length,
 * and this rule is longer than the `Host()` of the app it would then shadow. One label
 * deep, because that is exactly what the zone's wildcard DNS record covers - a deeper
 * name never resolves, so answering for it would be answering for nothing.
 *
 * `tls: {}` rather than a resolver, deliberately: ordering a certificate per unclaimed
 * name would hand anyone walking the zone the ability to burn the instance's ACME quota
 * one name at a time. Where the zone has a wildcard certificate the edge presents it
 * here; where it does not - the shipped resolver answers an HTTP challenge and cannot
 * issue a wildcard, so that needs the DNS credential - a browser gets the edge's default
 * certificate and warns before showing the page. The plain HTTP router below is what
 * makes that recoverable, and it is why such a zone is not redirected onto https. A zone
 * in `secureZones` has a trusted wildcard, so its plain HTTP redirects instead.
 *
 * The guard sits in front of both. Not for a rule of its own - there is no app here to
 * have one - but because this is the surface the subdomain sweep jail watches, and a ban
 * it issues is applied inside the guard. Without this, the jail would ban an address and
 * that address would carry on being served every unclaimed name it asked for.
 */
function vacantRouters(
    zones: readonly string[],
    defs: Map<string, string>,
    secureZones: ReadonlySet<string> = new Set()
): string[] {
    const ruleOf = (list: readonly string[]): string =>
        list
            .map(
                (zone) =>
                    `HostRegexp(\`^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?[.]${hostPattern(zone)}$\`)`
            )
            .join(" || ");
    // An empty rule: no denylist, no login, no inspection. It exists so the guard runs
    // at all, and what it does when it runs is the ban check every request gets.
    const empty = encodeGuardRule({
        deny: [],
        requireLogin: false,
        loginAllowLists: [],
        loginDeny: [],
        browserIntegrity: false,
        sqlInjectionProtection: false,
        xssProtection: false,
        emailObfuscation: false,
        presets: [],
        rules: []
    });
    defs.set(
        VACANT_CTX,
        `    ${VACANT_CTX}:\n      headers:\n        customRequestHeaders:\n          X-Polaris-Waf: "${empty}"`
    );
    defs.set(
        "polaris-waf-guard",
        `    polaris-waf-guard:\n      forwardAuth:\n        address: "${guardUrl()}/authz"`
    );
    const mw = `${VACANT_CTX}, polaris-waf-guard, ${VACANT_REWRITE}`;
    const routers = [
        `    ${VACANT}:\n      rule: "${ruleOf(zones)}"\n      entryPoints: [websecure]\n      priority: 1\n      service: ${VACANT}\n      middlewares: [${mw}]\n      tls: {}`
    ];
    // Served over plain HTTP as well, rather than redirected onto https: a name
    // nothing has deployed on may have no certificate a browser trusts, and a
    // warning interstitial in front of "there is nothing here" tells the visitor
    // less than the page does.
    const plain = zones.filter((zone) => !secureZones.has(zone));
    if (plain.length > 0) {
        routers.push(
            `    ${VACANT}-http:\n      rule: "${ruleOf(plain)}"\n      entryPoints: [web]\n      priority: 1\n      service: ${VACANT}\n      middlewares: [${mw}]`
        );
    }
    // A zone a trusted certificate covers redirects like every other address here.
    const secured = zones.filter((zone) => secureZones.has(zone));
    if (secured.length > 0) {
        routers.push(
            `    ${VACANT}-http-secure:\n      rule: "${ruleOf(secured)}"\n      entryPoints: [web]\n      priority: 1\n      service: ${VACANT}\n      middlewares: [polaris-redirect-https]`
        );
    }
    return routers;
}

/** Render Traefik dynamic config for a set of app routes. Shared by every Router
 *  implementation so local and remote edges serve byte-identical config. */
export function renderDynamicConfig(
    routes: readonly AppRoute[],
    options: RenderOptions = {}
): string {
    const routers: string[] = [];
    const services: string[] = [];
    // What protected sites need defined once beside the routes that use them.
    const tlsOptions = new Set<SiteOriginRoute["minTls"]>();
    const certOptions = new Set<SiteOriginRoute["minTls"]>();
    // A wildcard matches by pattern, which Traefik cannot attach a TLS option to.
    const certHosts = new Set(
        options.clientCa
            ? routes
                  .filter((route) => route.clientCertScopes && route.certResolver !== "none")
                  .map((route) => route.hostname.toLowerCase())
                  .filter((hostname) => !isWildcardHostname(hostname))
            : []
    );
    const transports = new Map<string, string>();
    const defs = new Map<string, string>([
        [
            "polaris-redirect-https",
            "    polaris-redirect-https:\n      redirectScheme:\n        scheme: https\n        permanent: true"
        ]
    ]);
    const zones =
        options.vacantAvailable === false ? [] : (options.vacantZones ?? []).filter(usableZone);
    // The guard serves the page, so it is one service reached by both the catch-all
    // router and every app route's error page.
    const vacant = zones.length > 0 || (options.vacantAvailable === true && routes.length > 0);
    if (vacant) {
        defs.set(
            VACANT_REWRITE,
            `    ${VACANT_REWRITE}:\n      replacePath:\n        path: "${VACANT_PATH}"`
        );
        // 502 and 504 only, and this list is narrower than it looks like it should be.
        //
        // The middleware matches the status the service RESPONDED with; it cannot tell
        // one Traefik produced from one the app chose. 503 is the status an app returns
        // to say it is in maintenance, usually with a `Retry-After` a client is meant to
        // read - so catching it would replace a deliberate answer, and its headers, with
        // a page claiming the app is not running. That is a worse lie than the bare
        // gateway error this feature exists to replace.
        //
        // 502 and 504 keep a residual version of the same problem: an app that is itself
        // a proxy can return them about ITS upstream. That is rarer than a maintenance
        // page, and in that case the two readings agree closely enough - something behind
        // this address is not answering - that the page is still true.
        defs.set(
            VACANT_ERRORS,
            `    ${VACANT_ERRORS}:\n      errors:\n        status: ["502", "504"]\n        service: ${VACANT}\n        query: "${VACANT_DOWN_PATH}"`
        );
        services.push(
            `    ${VACANT}:\n      loadBalancer:\n        servers:\n          - url: "${options.vacantUpstream ?? guardProxyUrl()}"`
        );
        // An asleep app is routed as it always is, to a container that is stopped: the
        // refusal is what brings this page up, saying it is waking rather than down.
        if (routes.some((route) => route.asleep === true)) {
            defs.set(
                VACANT_ASLEEP_ERRORS,
                `    ${VACANT_ASLEEP_ERRORS}:\n      errors:\n        status: ["502", "504"]\n        service: ${VACANT}\n        query: "${VACANT_ASLEEP_PATH}"`
            );
        }
    }
    for (const route of routes) {
        // A stored name that is not a hostname, or a path that is not a path, is left
        // out rather than written: the edge refusing this whole file over one row would
        // take every service on the machine down with it.
        const hostname = normalizeDeployHostname(route.hostname);
        if (!hostname || (route.pathPrefix !== undefined && !PATH_PREFIX.test(route.pathPrefix)))
            continue;
        const name = `polaris-app-${route.id}`;
        const service = route.servedBy ?? name;
        const dial = `${route.dialHost}:${route.dialPort}`;
        defs.set(exposure.EXPOSURE_HEADERS_MIDDLEWARE, exposure.exposureHeadersDefinition());
        defs.set(exposure.EXPOSURE_DENY_MIDDLEWARE, exposure.exposureDenyDefinition());
        const edge = edgeChain({ ...route, hostname }, name, defs, options);
        // First in the chain, so it wraps the rest of it and the service behind it. It
        // only ever fires on a status the app never returned, so nothing else in the
        // chain is affected by sitting inside it.
        const words = route.edge?.downPage;
        const own =
            vacant && options.wordsAvailable === true && words && (words.title || words.message)
                ? `${name}-down`
                : null;
        if (own && words)
            defs.set(
                own,
                `    ${own}:\n      errors:\n        status: ["502", "504"]\n        service: ${VACANT}\n        query: "${downPagePath(words)}"`
            );
        const appMw = [
            ...(vacant
                ? [route.asleep === true ? VACANT_ASLEEP_ERRORS : (own ?? VACANT_ERRORS)]
                : []),
            ...routeMiddlewares(route, name, defs, options, edge),
            // Last, so it strips the headers whatever an earlier middleware added.
            exposure.EXPOSURE_HEADERS_MIDDLEWARE
        ];
        const appMwLine = appMw.length > 0 ? `\n      middlewares: [${appMw.join(", ")}]` : "";
        const rule = yamlQuote(routeRule(route, hostname));
        const rank = `\n      priority: ${rankOf(route, options)}`;
        // A wildcard has no single name to order a certificate for over HTTP, so it is
        // served with whatever certificate the edge holds for that name - an uploaded
        // one, or the DNS-issued wildcard of the deploy domain.
        // Every router of a name takes the same option: Traefik falls back to its
        // default, which asks nobody, when two of them disagree.
        const asksCert = certHosts.has(hostname);
        const oldest = route.origin?.minTls ?? "1.2";
        const minTls = asksCert
            ? `\n        options: ${clientCertOption(oldest)}`
            : route.origin
              ? `\n        options: ${siteTlsOptionName(oldest)}`
              : "";
        if (asksCert) certOptions.add(oldest);
        const tls =
            route.certResolver === "le" && !isWildcardHostname(hostname)
                ? `\n      tls:\n        certResolver: letsencrypt${minTls}`
                : minTls
                  ? `\n      tls:${minTls}`
                  : "\n      tls: {}";
        if (route.origin && !asksCert) tlsOptions.add(route.origin.minTls);
        const transport = transportOf(route);
        if (transport) transports.set(transport.name, transport.body);
        const secure = route.certResolver !== "none";
        routers.push(
            `    ${name}:\n      rule: ${rule}\n      entryPoints: [${secure ? "websecure" : "web"}]${rank}\n      service: ${service}${appMwLine}${secure ? tls : ""}`
        );
        // The paths no app may answer (repository metadata, env files, source maps,
        // dumps) are refused by the edge itself, ranked above every router of the app.
        routers.push(
            `    ${name}-exposure:\n      rule: ${yamlQuote(exposure.exposureRule(routeRule(route, hostname)))}\n      entryPoints: [${secure ? "websecure" : "web"}]\n      priority: ${rankOf(route, options, exposure.EXPOSURE_RANK_BUMP)}\n      service: ${exposure.EXPOSURE_DENY_SERVICE}\n      middlewares: [${exposure.EXPOSURE_DENY_MIDDLEWARE}]${secure ? tls : ""}`
        );
        // A path-scoped limit is a router of its own over just that path, one rank
        // above the route it narrows, carrying the same chain plus its own limit - so
        // the service-wide limits still apply there too.
        edge.byPath.forEach((scoped, index) => {
            const chain = [...appMw, scoped.middleware];
            routers.push(
                `    ${name}-path-${index}:\n      rule: ${yamlQuote(routeRule(route, hostname, scoped.path))}\n      entryPoints: [${secure ? "websecure" : "web"}]\n      priority: ${rankOf(route, options, 1)}\n      service: ${service}\n      middlewares: [${chain.join(", ")}]${secure ? tls : ""}`
            );
        });
        if (secure) {
            // The http router redirects to https; the allowlist and the flood limits
            // still apply here, but the guard and everything after it run only on the
            // canonical https URL (redirect goes first).
            const httpMw = [
                ...appMw.filter(
                    (m) =>
                        m !== "polaris-waf-guard" &&
                        m !== CLIENT_CERT_CLEAR &&
                        m !== CLIENT_CERT_PASS &&
                        m !== VACANT_ERRORS &&
                        m !== VACANT_ASLEEP_ERRORS &&
                        m !== exposure.EXPOSURE_HEADERS_MIDDLEWARE &&
                        !m.endsWith("-waf-ctx") &&
                        !edge.late.includes(m)
                ),
                "polaris-redirect-https"
            ];
            routers.push(
                `    ${name}-http:\n      rule: ${rule}\n      entryPoints: [web]${rank}\n      service: ${service}\n      middlewares: [${httpMw.join(", ")}]`
            );
        }
        // A proxied route dials the guard instead of the app; the app's own address
        // travels in the signed header above, so the guard is the only thing that
        // learns it.
        const upstream = proxied(route, options)
            ? guardProxyUrl()
            : `${route.origin?.scheme ?? "http"}://${dial}`;
        if (route.servedBy) continue;
        if (route.canary) services.push(...canaryBlocks(name, route, route.canary, upstream));
        else services.push(serviceBlock(name, route, upstream));
    }
    // Last, so it loses the length-ranked tie to every app router above it.
    if (zones.length > 0)
        routers.push(...vacantRouters(zones, defs, new Set(options.vacantSecureZones ?? [])));
    if (routers.length === 0) return NO_ROUTES_FILE;
    const middlewares = [...defs.values()].join("\n");
    const transportDefs = [...transports].map(([name, body]) => `    ${name}:\n${body}`);
    const transportSection =
        transportDefs.length > 0 ? `\n  serversTransports:\n${transportDefs.join("\n")}` : "";
    const tlsDefs = [
        ...[...tlsOptions]
            .sort()
            .map((min) => `    ${siteTlsOptionName(min)}:\n      minVersion: ${TLS_VERSION[min]}`),
        ...[...certOptions]
            .sort()
            .map(
                (min) =>
                    `    ${clientCertOption(min)}:\n      minVersion: ${TLS_VERSION[min]}\n      clientAuth:\n        caFiles:\n          - ${JSON.stringify(options.clientCa ?? "")}\n        clientAuthType: VerifyClientCertIfGiven`
            )
    ];
    const tlsSection = tlsDefs.length > 0 ? `tls:\n  options:\n${tlsDefs.join("\n")}\n` : "";
    return `http:\n  routers:\n${routers.join("\n")}\n  services:\n${services.join("\n")}\n  middlewares:\n${middlewares}${transportSection}\n${tlsSection}`;
}

/**
 * A route's service: the one upstream, or - for a service running several copies -
 * each copy by name, with the visitor pinned to one of them when asked, and a copy
 * that fails the health path left out until it passes again.
 */
function serviceBlock(name: string, route: AppRoute, upstream: string): string {
    const copies = route.dialHosts ?? [];
    const transport = transportOf(route)?.name;
    const use = transport ? `\n        serversTransport: ${transport}` : "";
    if (copies.length <= 1) {
        return `    ${name}:\n      loadBalancer:\n        servers:\n          - url: "${upstream}"${use}`;
    }
    const lines = [
        `    ${name}:`,
        "      loadBalancer:",
        "        servers:",
        ...copies.map((host) => `          - url: "http://${host}:${route.dialPort}"`),
        ...(transport ? [`        serversTransport: ${transport}`] : [])
    ];
    if (route.sticky) {
        lines.push(
            "        sticky:",
            "          cookie:",
            `            name: ${STICKY_COOKIE}`,
            "            httpOnly: true",
            "            sameSite: lax"
        );
    }
    if (route.healthPath) {
        lines.push(
            "        healthCheck:",
            `          path: ${yamlQuote(route.healthPath)}`,
            "          interval: 10s",
            "          timeout: 3s"
        );
    }
    return lines.join("\n");
}

/** The cookie that keeps a visitor on the version - current or canary - that
 *  answered them first. */
export const RELEASE_COOKIE = "polaris_release";

/**
 * A route split between the current release and a canary: a weighted service over
 * the two, sticky so a visitor never flips between versions mid-session, each half
 * a service of its own.
 */
function canaryBlocks(
    name: string,
    route: AppRoute,
    canary: NonNullable<AppRoute["canary"]>,
    upstream: string
): string[] {
    const percent = Math.min(50, Math.max(1, Math.round(canary.percent)));
    const transport = transportOf(route)?.name;
    const use = transport ? `\n        serversTransport: ${transport}` : "";
    return [
        [
            `    ${name}:`,
            "      weighted:",
            "        services:",
            `          - name: ${name}-current`,
            `            weight: ${100 - percent}`,
            `          - name: ${name}-canary`,
            `            weight: ${percent}`,
            "        sticky:",
            "          cookie:",
            `            name: ${RELEASE_COOKIE}`,
            "            httpOnly: true",
            "            sameSite: lax"
        ].join("\n"),
        serviceBlock(`${name}-current`, route, upstream),
        `    ${name}-canary:\n      loadBalancer:\n        servers:\n          - url: ${yamlQuote(canary.upstream)}${use}`
    ];
}

/** The file in the edge's watched directory that holds every deployed app's route. */
const FILE = "polaris-apps.yml";

/** The Polaris host's own edge: writes the Traefik file-provider config it watches. */
/** The vacant zones the stored wildcard certificate covers. Imported late: the
 *  certificate service reaches the deploy service, which reaches this module. */
async function trustedVacantZones(zones: readonly string[]): Promise<string[]> {
    if (zones.length === 0) return [];
    const base = await import("@/lib/wildcard-cert-service")
        .then((module) => module.trustedWildcardBase())
        .catch(() => null);
    return base ? zones.filter((zone) => zone.toLowerCase() === base) : [];
}

/** The authority to write beside routes that ask for a certificate, or null when none
 *  does or there is none to be had, which leaves those routes closed. */
export async function clientCaFor(routes: readonly AppRoute[]): Promise<string | null> {
    if (!routes.some((route) => route.clientCertScopes)) return null;
    try {
        const { clientAuthority } = await import("@/lib/firewall/client-certs");
        return (await clientAuthority()).cert;
    } catch (caught) {
        console.error(
            "polaris: no authority for client certificates; the services that ask for one stay closed:",
            caught instanceof Error ? caught.message : caught
        );
        return null;
    }
}

export class LocalRouter implements Router {
    private readonly file = FILE;

    /** `vacantZones` are the deploy zones whose unclaimed names get the "nothing is
     *  running here" page. The caller resolves them, because the zone layout is Polaris
     *  state and this module is the seam that must work for a remote edge too.
     *  `force` rewrites the file even when it already holds these routes. */
    public constructor(
        private readonly vacantZones: readonly string[] = [],
        private readonly force = false
    ) {}

    public async sync(routes: readonly AppRoute[]): Promise<void> {
        // Only worth asking when something would actually be pointed at the proxy.
        const wantsFrame = routes.some((route) => route.frameAncestors !== undefined);
        const wantsProxy =
            wantsFrame ||
            routes.some(
                (route) =>
                    route.emailObfuscation === true || wafProtectionsNeedProxy(route.protections)
            );
        const [proxyAvailable, vacantUpstream, frameAvailable] = await Promise.all([
            wantsProxy ? guardProxyReachable() : Promise.resolve(true),
            guardVacantUpstream(),
            wantsFrame ? guardSupportsFeature("frame") : Promise.resolve(false)
        ]);
        // The words are only read on the listener no visitor reaches, so a guard that
        // serves the page on the other one shows the plain page instead.
        const wordsAvailable =
            vacantUpstream === guardUrl() && (await guardSupportsFeature("maintenance"));
        if (wantsProxy && !proxyAvailable) {
            const affected = routes.filter((route) => route.emailObfuscation === true).length;
            console.warn(
                `polaris: the edge guard's proxy is not answering on ${guardProxyUrl()}; routing ${affected} domain(s) direct, without email obfuscation. Update the polaris-edge-guard container to restore it.`
            );
        }
        const vacantAvailable = vacantUpstream !== null;
        if (!vacantAvailable) {
            console.warn(
                `polaris: the edge guard does not serve ${VACANT_PATH} on ${guardProxyUrl()}; an unused hostname keeps answering with the edge's own 404 and a stopped app with Bad Gateway. Update the polaris-edge-guard container to restore it.`
            );
        }
        const challenged = routes.filter((route) => route.challenge === true).length;
        if (challenged > 0 && !(await guardSupportsChallenge())) {
            console.warn(
                `polaris: ${challenged} route(s) ask visitors for the browser challenge, but the edge guard on ${guardUrl()} does not enforce it; they are served unchallenged. Update the polaris-edge-guard container to restore it.`
            );
        }
        const limited = routes.filter((route) => wafProtectionsNeedGuard(route.protections)).length;
        if (limited > 0 && !(await guardSupportsFeature("protections"))) {
            console.warn(
                `polaris: ${limited} route(s) have limits or bot protections the edge guard on ${guardUrl()} does not enforce. Update the polaris-edge-guard container to restore them.`
            );
        }
        // Atomic, because this one file is the whole of how every deployed domain is
        // reached: written in place, a failed or interrupted write leaves it empty, and
        // an empty routing file is an edge that answers `404 page not found` for every
        // service while all of them are running. See `traefik-dynamic`.
        const clientCa = await clientCaFor(routes);
        await writeDynamicFile(
            this.file,
            renderDynamicConfig(routes, {
                ...(clientCa ? { clientCa } : {}),
                proxyAvailable,
                vacantAvailable,
                ...(vacantUpstream ? { vacantUpstream } : {}),
                frameAvailable: frameAvailable && proxyAvailable,
                wordsAvailable,
                vacantZones: this.vacantZones,
                vacantSecureZones: await trustedVacantZones(this.vacantZones)
            }),
            { force: this.force }
        );
    }
}
