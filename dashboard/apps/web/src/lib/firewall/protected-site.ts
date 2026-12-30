/**
 * A protected site: a hostname that is not hosted on Polaris but is fronted by it,
 * Cloudflare-style. Everything here is pure and free of server-only imports, so the
 * onboarding forms and the server actions normalize and validate through one module
 * and the state machine and the DNS / certificate judgments can be asserted without
 * a database or a network.
 */

import { z } from "zod";

/** How traffic arrives: the record points at Polaris, or the origin dials out. */
export const SITE_MODES = ["dns", "tunnel"] as const;
export type SiteMode = (typeof SITE_MODES)[number];

/**
 * Encryption toward the origin, as Cloudflare names them.
 * flexible - plain HTTP; full - HTTPS with any certificate; strict - HTTPS with a
 * trusted certificate that names the origin.
 */
export const TLS_MODES = ["flexible", "full", "strict"] as const;
export type TlsMode = (typeof TLS_MODES)[number];

/** The oldest TLS version accepted from a visitor. */
export const MIN_TLS_VERSIONS = ["1.0", "1.1", "1.2", "1.3"] as const;
export type MinTls = (typeof MIN_TLS_VERSIONS)[number];

export const DEFAULT_TLS_MODE: TlsMode = "full";
export const DEFAULT_MIN_TLS: MinTls = "1.2";

/** Every step of onboarding, each a page of its own. "connector" exists in tunnel mode only. */
export const SITE_STEPS = ["method", "connector", "dns", "certificate", "origin", "live"] as const;
export type SiteStep = (typeof SITE_STEPS)[number];

/**
 * The steps a site goes through, in order. In tunnel mode the connector comes first:
 * the origin has to be dialing out before anything else can be seen to work, and the
 * name still points at Polaris (only the origin's address is hidden).
 */
export function stepsFor(mode: string): readonly SiteStep[] {
    return mode === "tunnel"
        ? ["method", "connector", "dns", "certificate", "origin", "live"]
        : ["method", "dns", "certificate", "origin", "live"];
}

/** The id prefix every protected site's route carries (and so its router name). */
export const SITE_ROUTE_PREFIX = "site-";

/** The platforms a connector's install command is written for. */
export const CONNECTOR_PLATFORMS = ["linux", "macos", "windows"] as const;
export type ConnectorPlatform = (typeof CONNECTOR_PLATFORMS)[number];

/** A name as a visitor types it: two or more labels, no wildcard, not an address. */
const LABEL = /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/;

/**
 * The hostname a site answers on, or null when the text is not one.
 *
 * Accepts what people paste: a scheme, a path, a port, a trailing dot, capitals.
 * A wildcard or an address is refused - a certificate is ordered per name, and an
 * address is not a name anybody can point a record at.
 */
export function normalizeSiteHostname(input: string): string | null {
    let text = input.trim().toLowerCase();
    if (text === "") return null;
    text = text.replace(/^[a-z][a-z0-9+.-]*:\/\//, "");
    text = text.split(/[/?#]/, 1)[0] ?? "";
    text = text.replace(/:\d+$/, "").replace(/\.$/, "");
    if (text.length === 0 || text.length > 253) return null;
    if (/^\d{1,3}(\.\d{1,3}){3}$/.test(text) || text.includes(":")) return null;
    const labels = text.split(".");
    if (labels.length < 2) return null;
    if (!labels.every((label) => LABEL.test(label))) return null;
    // A name made only of digits at the end is an address in disguise, never a TLD.
    if (/^\d+$/.test(labels[labels.length - 1] ?? "")) return null;
    return text;
}

/** An origin, as stored: where Polaris forwards to. */
export interface SiteOrigin {
    readonly scheme: "http" | "https";
    /** Host as dialed: a name, an IPv4 address, or a bracketed IPv6 address. */
    readonly host: string;
    readonly port: number;
    /** `scheme://host:port`, the one form that is stored and compared. */
    readonly url: string;
}

/**
 * The origin a pasted address names, or null. Only scheme, host and port survive:
 * a path, a query, credentials or anything else is refused rather than dropped, since
 * "http://user:pass@host/admin" is somebody expecting those to be used.
 */
export function normalizeOrigin(input: string): SiteOrigin | null {
    const text = input.trim();
    if (text === "") return null;
    const withScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(text) ? text : `https://${text}`;
    let url: URL;
    try {
        url = new URL(withScheme);
    } catch {
        return null;
    }
    const scheme = url.protocol === "http:" ? "http" : url.protocol === "https:" ? "https" : null;
    if (!scheme || url.username || url.password || url.search || url.hash) return null;
    if (url.pathname !== "/" && url.pathname !== "") return null;
    const host = url.hostname.toLowerCase();
    if (host === "" || host.length > 253) return null;
    const port = url.port ? Number(url.port) : scheme === "https" ? 443 : 80;
    if (!Number.isInteger(port) || port < 1 || port > 65535) return null;
    return { scheme, host, port, url: `${scheme}://${host}:${port}` };
}

/** The scheme an origin is dialed with, which the encryption mode decides. */
export function originScheme(tlsMode: TlsMode): "http" | "https" {
    return tlsMode === "flexible" ? "http" : "https";
}

/** The encryption mode an origin's own scheme suggests, when none was chosen. */
export function defaultTlsMode(scheme: "http" | "https"): TlsMode {
    return scheme === "http" ? "flexible" : DEFAULT_TLS_MODE;
}

/**
 * The origin and encryption mode that result from changing one or both.
 *
 * They are one fact: the mode decides the scheme the origin is dialed with. Changing
 * only the mode re-schemes the origin (and its port, when it was the scheme's default);
 * changing only the origin picks the mode its scheme implies; changing both has to
 * agree. Null when the result is not a usable origin or the two disagree.
 */
export function reconcileOrigin(
    currentUrl: string,
    currentMode: TlsMode,
    patch: { readonly origin?: string; readonly tlsMode?: TlsMode }
): { origin: SiteOrigin; tlsMode: TlsMode } | null {
    const origin = normalizeOrigin(patch.origin ?? currentUrl);
    if (!origin) return null;
    if (patch.tlsMode === undefined) {
        if (patch.origin === undefined) return { origin, tlsMode: currentMode };
        const tlsMode =
            origin.scheme === "http"
                ? "flexible"
                : currentMode === "flexible"
                  ? DEFAULT_TLS_MODE
                  : currentMode;
        return { origin, tlsMode };
    }
    const scheme = originScheme(patch.tlsMode);
    if (patch.origin !== undefined) {
        return scheme === origin.scheme ? { origin, tlsMode: patch.tlsMode } : null;
    }
    if (scheme === origin.scheme) return { origin, tlsMode: patch.tlsMode };
    const wasDefault = origin.port === (origin.scheme === "https" ? 443 : 80);
    const port = wasDefault ? (scheme === "https" ? 443 : 80) : origin.port;
    const moved = normalizeOrigin(`${scheme}://${origin.host}:${port}`);
    return moved ? { origin: moved, tlsMode: patch.tlsMode } : null;
}

/** The form every screen and action that creates a site goes through. */
export const protectedSiteInputSchema = z
    .object({
        hostname: z.string().max(300),
        origin: z.string().max(300),
        mode: z.enum(SITE_MODES).default("dns"),
        tlsMode: z.enum(TLS_MODES).optional(),
        minTls: z.enum(MIN_TLS_VERSIONS).default(DEFAULT_MIN_TLS)
    })
    .strict()
    .transform((input, ctx) => {
        const hostname = normalizeSiteHostname(input.hostname);
        if (!hostname) {
            ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["hostname"], message: "hostname" });
            return z.NEVER;
        }
        const origin = normalizeOrigin(input.origin);
        if (!origin) {
            ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["origin"], message: "origin" });
            return z.NEVER;
        }
        // The origin cannot be the site itself: the name points here, so the request
        // would come straight back.
        if (origin.host === hostname) {
            ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["origin"], message: "loop" });
            return z.NEVER;
        }
        if (input.mode === "tunnel" && !isTunnelTarget(origin.host)) {
            ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["origin"], message: "target" });
            return z.NEVER;
        }
        const tlsMode = input.tlsMode ?? defaultTlsMode(origin.scheme);
        // The edge reaches a tunnel by the tunnel's own name, so there is no origin
        // name to verify a certificate against: the tunnel itself is the encrypted,
        // authenticated hop.
        if (input.mode === "tunnel" && tlsMode === "strict") {
            ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["tlsMode"], message: "strict" });
            return z.NEVER;
        }
        // Plain HTTP is only the origin's scheme under "flexible", and the other way
        // round: refusing the mismatch beats silently dialing something else.
        if (originScheme(tlsMode) !== origin.scheme) {
            ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["tlsMode"], message: "scheme" });
            return z.NEVER;
        }
        return { hostname, origin, mode: input.mode, tlsMode, minTls: input.minTls };
    });
export type ProtectedSiteInput = z.input<typeof protectedSiteInputSchema>;
export type ProtectedSiteValues = z.output<typeof protectedSiteInputSchema>;

/* -------------------------------------------------------------------------- */
/* Tunnel origins                                                              */
/* -------------------------------------------------------------------------- */

/**
 * The host the connector dials, which its config carries as plain text: a name or an
 * IPv4 address. A bracketed IPv6 address is not representable there.
 */
export function isTunnelTarget(host: string): boolean {
    return /^[a-z0-9.-]+$/i.test(host);
}

/** Names Polaris's own containers answer to on its internal networks. */
const INTERNAL_NAMES: ReadonlySet<string> = new Set([
    "postgres",
    "web",
    "livekit",
    "caddy",
    "mdns",
    "hostd",
    "desktop-gateway",
    "shell-host",
    "traefik",
    "edge-guard",
    "mc-router",
    "host.docker.internal",
    "gateway.docker.internal"
]);

/**
 * Whether a tunnel origin names something that belongs to Polaris itself.
 *
 * A tunnel origin may be a private address - that is the point: the connector runs on
 * the origin's own network, and `localhost` there is the origin. What it may not be is
 * Polaris's own: its internal service names, the host gateway, or the addresses Polaris
 * answers on. Somebody could run the connector on the Polaris machine, and then the
 * "origin" would be a way to the dashboard, the database or the host daemon.
 * `own` is the set of addresses and names Polaris answers on.
 */
export function isOwnAddress(host: string, own: readonly string[]): boolean {
    const name = host.toLowerCase().replace(/^\[|\]$/g, "").replace(/\.$/, "");
    if (INTERNAL_NAMES.has(name) || name.endsWith(".internal")) return true;
    if (/^polaris-[a-z0-9-]+$/.test(name) || /^wg-(pub|nat)-[a-f0-9]+$/.test(name)) return true;
    return own.some((address) => address.toLowerCase() === name);
}

/* -------------------------------------------------------------------------- */
/* Onboarding state machine                                                   */
/* -------------------------------------------------------------------------- */

/** What is known about a site, as the state machine reads it. */
export interface SiteFacts {
    readonly mode: string;
    readonly enabled: boolean;
    /** Tunnel mode: when the connector was first seen connected. */
    readonly connectorOkAt?: Date | null;
    readonly dnsOkAt: Date | null;
    readonly certOkAt: Date | null;
    readonly originOkAt: Date | null;
    readonly liveAt: Date | null;
}

export interface SiteProgress {
    /** The steps this site goes through, in order. */
    readonly steps: readonly SiteStep[];
    /** The step the owner should be on: the first one not done. */
    readonly current: SiteStep;
    readonly done: Readonly<Record<SiteStep, boolean>>;
    /** Whether the route is published: DNS proven (and, in tunnel mode, the connector
     *  seen) and not switched off. */
    readonly routed: boolean;
    /** Setting up, live, or switched off. */
    readonly state: "setup" | "live" | "off";
}

/**
 * Where a site is in onboarding.
 *
 * The order is the order things can be known: the method is chosen on creation, a
 * record has to resolve here before a certificate can be ordered (and the route is not
 * published until it does, so no certificate is ever ordered for a name pointing
 * elsewhere), the certificate has to exist before the origin can be reached the way a
 * visitor reaches it, and "live" is the owner's confirmation of all of it.
 */
export function siteProgress(facts: SiteFacts): SiteProgress {
    const steps = stepsFor(facts.mode);
    const done: Record<SiteStep, boolean> = {
        method: true,
        // A site that dials nothing out has no connector to wait for.
        connector: facts.mode !== "tunnel" || (facts.connectorOkAt ?? null) !== null,
        dns: facts.dnsOkAt !== null,
        certificate: facts.certOkAt !== null,
        origin: facts.originOkAt !== null,
        live: facts.liveAt !== null
    };
    const current = steps.find((step) => !done[step]) ?? "live";
    const state = !facts.enabled ? "off" : done.live ? "live" : "setup";
    // The route points at the tunnel's own endpoint, so it is only published once a
    // connector has been seen there: before that it would answer 502 to a visitor.
    return { steps, current, done, routed: facts.enabled && done.dns && done.connector, state };
}

/** The earliest step a page may be opened at: a step is reachable once every step
 *  before it is done, so a link cannot skip the certificate. */
export function stepReachable(progress: SiteProgress, step: SiteStep): boolean {
    const index = progress.steps.indexOf(step);
    if (index < 0) return false;
    return progress.steps.slice(0, index).every((before) => progress.done[before]);
}

/* -------------------------------------------------------------------------- */
/* DNS                                                                         */
/* -------------------------------------------------------------------------- */

/** The record to type at the registrar. */
export interface DnsInstruction {
    readonly type: "A";
    /** The full name, which every DNS panel accepts or shortens by itself. */
    readonly name: string;
    readonly value: string;
}

export function dnsInstruction(hostname: string, address: string): DnsInstruction {
    return { type: "A", name: hostname, value: address };
}

/** What a DNS check found, as a code the screen words itself. */
export type DnsVerdict =
    | { readonly ok: true }
    | { readonly ok: false; readonly reason: "none" }
    | { readonly ok: false; readonly reason: "elsewhere"; readonly found: readonly string[] }
    | { readonly ok: false; readonly reason: "partial"; readonly found: readonly string[] };

/**
 * Whether a name answers with Polaris's address.
 *
 * Every answer has to be ours: a name that also answers with the old host sends some
 * visitors there, and a certificate challenge lands on whichever one the resolver
 * picks - "partial" says that instead of passing it.
 */
export function judgeDns(answers: readonly string[], accepted: readonly string[]): DnsVerdict {
    const found = [...new Set(answers)];
    if (found.length === 0) return { ok: false, reason: "none" };
    const ours = found.filter((address) => accepted.includes(address));
    if (ours.length === found.length) return { ok: true };
    if (ours.length === 0) return { ok: false, reason: "elsewhere", found };
    return { ok: false, reason: "partial", found: found.filter((a) => !accepted.includes(a)) };
}

/** A verdict as the short code stored in `dnsDetail`: `none`, `elsewhere:1.2.3.4`. */
export function encodeDetail(verdict: DnsVerdict): string | null {
    if (verdict.ok) return null;
    return verdict.reason === "none" ? "none" : `${verdict.reason}:${verdict.found.join(",")}`;
}

/** The code back into its parts, for the screen. */
export function decodeDetail(detail: string | null): { reason: string; found: string[] } | null {
    if (!detail) return null;
    const [reason = "", rest = ""] = detail.split(":", 2);
    return { reason, found: rest === "" ? [] : rest.split(",") };
}

/* -------------------------------------------------------------------------- */
/* Certificate                                                                 */
/* -------------------------------------------------------------------------- */

/** What a TLS handshake showed of the certificate the edge presents for a name. */
export interface PresentedCertificate {
    readonly authorized: boolean;
    readonly names: readonly string[];
    readonly issuer: string;
    readonly validTo: Date | null;
}

/** The edge's placeholder, presented while a real certificate is still being ordered. */
const DEFAULT_CERT = /traefik default cert/i;

export type CertVerdict =
    | { readonly ok: true; readonly validTo: Date | null }
    | { readonly ok: false; readonly reason: "unreachable" | "default" | "name" | "untrusted" };

/** Whether a name `pattern` (possibly `*.example.com`) covers `hostname`. */
export function certNameCovers(pattern: string, hostname: string): boolean {
    const name = pattern.toLowerCase();
    if (name === hostname) return true;
    if (!name.startsWith("*.")) return false;
    const rest = hostname.split(".").slice(1).join(".");
    return rest === name.slice(2);
}

/** Judge a presented certificate for `hostname`; null presented is a failed connect. */
export function judgeCertificate(
    hostname: string,
    presented: PresentedCertificate | null,
    now: Date = new Date()
): CertVerdict {
    if (!presented) return { ok: false, reason: "unreachable" };
    if (DEFAULT_CERT.test(presented.issuer)) return { ok: false, reason: "default" };
    if (!presented.names.some((name) => certNameCovers(name, hostname)))
        return { ok: false, reason: "name" };
    if (!presented.authorized || (presented.validTo && presented.validTo < now))
        return { ok: false, reason: "untrusted" };
    return { ok: true, validTo: presented.validTo };
}
