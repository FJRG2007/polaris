/**
 * Whether the server's bare public address still opens the dashboard, who it
 * answers to (lib/public-ip-policy), the access links an administrator hands
 * out for it, and the hosts sign-in is accepted on because of it
 * (lib/public-ip-access-token).
 *
 * Before the dashboard has a domain, the address is how a VPS is reached at
 * all, so it stays open to a browser holding an access credential. Once a domain
 * is set the edge closes it - the domain has HTTPS with a real certificate, the
 * address only the self-signed one - unless an administrator keeps it from
 * Admin > Domains, or chose a policy that opens it (open, or by rules).
 */

import { randomBytes } from "node:crypto";
import { loadEnv } from "@polaris/config";
import { getSetting, getSettings, setSetting } from "@/lib/setting-store";
import { originIp, originUserAgent, userAgentAllowed } from "@polaris/core";
import {
    accessLinkLive,
    readAccessLinks,
    readPublicIpPolicy,
    rulesAllowSomeone,
    withAccessLink,
    type PublicIpPolicy,
    type PublicIpRules,
    type StoredAccessLink
} from "@/lib/public-ip-policy";
import {
    ACCESS_LINK_PARAM,
    IP_ACCESS_COOKIE,
    IP_ACCESS_HEADER,
    PUBLIC_IP_HEADER,
    PUBLIC_IP_POLICY_STAMP,
    publicIpv4Host,
    readAccessLink,
    readIpAccess,
    signAccessLink,
    signLinkGrant
} from "@/lib/public-ip-access-token";

/** "keep" when an administrator keeps the public address open beside a domain. */
export const PUBLIC_IP_KEEP_KEY = "auth.publicIpKeep";
/** The policy (lib/public-ip-policy), as JSON. Absent is the access-link-only default. */
export const PUBLIC_IP_POLICY_KEY = "auth.publicIpPolicy";
/** The access links an administrator created, as JSON. Never their tokens. */
export const PUBLIC_IP_LINKS_KEY = "auth.publicIpLinks";

/** One access link as the card lists it. */
export interface AccessLinkView {
    readonly id: string;
    readonly label: string;
    readonly createdAt: string;
    readonly expiresAt: string;
    readonly revoked: boolean;
}

export interface PublicIpAccessView {
    /** Kept open beside a domain. */
    readonly keep: boolean;
    /** Whether the dashboard has a domain, which is what closes the address by default. */
    readonly hasDomain: boolean;
    /** The domain to use instead, when there is one. */
    readonly domain: string | null;
    /** Who the address answers to. Absent from a copy kept before it existed. */
    readonly policy?: PublicIpPolicy;
    /** The access links created, newest first. */
    readonly links?: readonly AccessLinkView[];
}

export async function publicIpKept(): Promise<boolean> {
    return (await getSetting(PUBLIC_IP_KEEP_KEY)) === "keep";
}

export async function setPublicIpKept(keep: boolean): Promise<void> {
    await setSetting(PUBLIC_IP_KEEP_KEY, keep ? "keep" : "close");
}

export async function publicIpPolicy(): Promise<PublicIpPolicy> {
    return readPublicIpPolicy(await getSetting(PUBLIC_IP_POLICY_KEY));
}

/** Saves a policy already validated by `publicIpPolicySchema`. */
export async function setPublicIpPolicy(policy: PublicIpPolicy): Promise<void> {
    await setSetting(PUBLIC_IP_POLICY_KEY, JSON.stringify(policy));
}

/**
 * Whether the address is open at the edge: always before a domain; beside one
 * only when kept, or when the policy itself opens it.
 */
export function publicIpOpen(input: { readonly hasDomain: boolean; readonly keep: boolean; readonly mode: PublicIpPolicy["mode"] }): boolean {
    return !input.hasDomain || input.keep || input.mode !== "link";
}

async function accessLinks(): Promise<StoredAccessLink[]> {
    return readAccessLinks(await getSetting(PUBLIC_IP_LINKS_KEY));
}

function linkView(link: StoredAccessLink): AccessLinkView {
    return {
        id: link.id,
        label: link.label,
        createdAt: new Date(link.createdAt).toISOString(),
        expiresAt: new Date(link.expiresAt).toISOString(),
        revoked: link.revokedAt !== null
    };
}

export async function publicIpAccessView(): Promise<PublicIpAccessView> {
    const { dashboardHosts } = await import("./domain-edge");
    const [keep, hosts, policy, links] = await Promise.all([publicIpKept(), dashboardHosts(), publicIpPolicy(), accessLinks()]);
    return {
        keep,
        hasDomain: hosts.length > 0,
        domain: hosts[0] ?? null,
        policy,
        links: links
            .slice()
            .sort((a, b) => b.createdAt - a.createdAt)
            .map(linkView)
    };
}

/**
 * Create an access link for `address` (the server's public IPv4). Returns the
 * whole link, shown once: only its id is kept, so it cannot be read back later.
 * `ca` is the local CA's fingerprint, carried so an app can accept the address's
 * own certificate the way it accepts a local address's (`local-ca-pin`): the
 * link comes from a signed-in administrator, which is what vouches for it.
 */
export async function createAccessLink(input: {
    readonly address: string;
    readonly label: string;
    readonly hours: number;
    readonly createdBy: string;
    readonly ca?: string | null;
    readonly now?: number;
}): Promise<{ readonly url: string; readonly link: AccessLinkView }> {
    const secret = loadEnv().POLARIS_AUTH_SECRET;
    if (!secret) throw new Error("no auth secret");
    const now = input.now ?? Date.now();
    const link: StoredAccessLink = {
        id: randomBytes(12).toString("base64url"),
        label: input.label,
        createdAt: now,
        expiresAt: now + input.hours * 3_600_000,
        revokedAt: null,
        createdBy: input.createdBy
    };
    const token = await signAccessLink(secret, { id: link.id, issued: link.createdAt, expires: link.expiresAt });
    await setSetting(PUBLIC_IP_LINKS_KEY, JSON.stringify(withAccessLink(await accessLinks(), link, now)));
    return { url: accessLinkUrl(input.address, token, input.ca ?? null), link: linkView(link) };
}

/** `https://<address>/oauth/setup?access=<token>[&ca=<sha256>]`: the one path the edge lets through without a credential. */
export function accessLinkUrl(address: string, token: string, ca: string | null): string {
    const url = new URL(`https://${address}/oauth/setup`);
    url.searchParams.set(ACCESS_LINK_PARAM, token);
    if (ca && /^[0-9a-f]{64}$/.test(ca)) url.searchParams.set("ca", ca);
    return url.toString();
}

/** Revoke a link, which also signs out every device it let in. False when there is no such link. */
export async function revokeAccessLink(id: string, now = Date.now()): Promise<boolean> {
    const links = await accessLinks();
    const link = links.find((entry) => entry.id === id);
    if (!link) return false;
    if (link.revokedAt === null) link.revokedAt = now;
    await setSetting(PUBLIC_IP_LINKS_KEY, JSON.stringify(links));
    return true;
}

/** What one request carries and comes from, as the gate needs it. */
export interface PublicIpRequest {
    /** The cookie's value, or the header's: the same credential either way. */
    readonly credential: string | null;
    /** An access link's token, on the link's own path. */
    readonly accessToken: string | null;
    readonly ip: string | undefined;
    readonly userAgent: string | undefined;
}

export type PublicIpVerdict = { readonly action: "pass" } | { readonly action: "grant"; readonly credential: string } | { readonly action: "refuse"; readonly reason: "no-access" | "link-invalid" };

/**
 * Whether the rules let this client in: the address and region rules shared links
 * use (`evaluateNetworkRules`, which fails open on an unresolved country the way
 * those do), and the client patterns API keys use. Both must pass. Rules that let
 * nobody in refuse everybody - never read as "no restriction".
 */
export async function rulesAdmit(rules: PublicIpRules, ip: string | undefined, userAgent: string | undefined): Promise<boolean> {
    if (!rulesAllowSomeone(rules)) return false;
    if (!userAgentAllowed(rules, userAgent)) return false;
    const { evaluateNetworkRules } = await import("./network-rules");
    const network = await evaluateNetworkRules(rules, ip);
    return network.allowed;
}

/**
 * The one decision for a request on the public address, made where the database
 * is: a credential that verifies (and, for an access link's, whose link is not
 * revoked) passes in every mode; an access link's token is exchanged for a
 * credential; otherwise the policy decides.
 */
export async function decidePublicIpRequest(
    request: PublicIpRequest,
    deps: {
        readonly secret?: string;
        readonly policy?: PublicIpPolicy;
        readonly links?: readonly StoredAccessLink[];
        readonly now?: number;
    } = {}
): Promise<PublicIpVerdict> {
    const secret = deps.secret ?? loadEnv().POLARIS_AUTH_SECRET;
    const now = deps.now ?? Date.now();
    let stored: Map<string, string> | null = null;
    const settings = async () => (stored ??= await getSettings([PUBLIC_IP_POLICY_KEY, PUBLIC_IP_LINKS_KEY]));
    const links = async () => deps.links ?? readAccessLinks((await settings()).get(PUBLIC_IP_LINKS_KEY));

    const held = await readIpAccess(secret, request.credential, now);
    if (held?.kind === "setup") return { action: "pass" };
    if (held?.kind === "link" && accessLinkLive(await links(), held.id)) return { action: "pass" };

    if (request.accessToken) {
        const link = await readAccessLink(secret, request.accessToken, now);
        if (!link || !secret || !accessLinkLive(await links(), link.id)) return { action: "refuse", reason: "link-invalid" };
        return { action: "grant", credential: await signLinkGrant(secret, link.id, now) };
    }

    const policy = deps.policy ?? readPublicIpPolicy((await settings()).get(PUBLIC_IP_POLICY_KEY));
    if (policy.mode === "open") return { action: "pass" };
    if (policy.mode === "rules" && (await rulesAdmit(policy.rules, request.ip, request.userAgent))) return { action: "pass" };
    return { action: "refuse", reason: "no-access" };
}

/** The credential a request carries: the header an app sends, else the cookie. */
export function carriedCredential(headers: Headers): string | null {
    const header = headers.get(IP_ACCESS_HEADER)?.trim();
    if (header) return header;
    const cookie = new RegExp(`(?:^|;\\s*)${IP_ACCESS_COOKIE.replace(".", "\\.")}=([^;]+)`).exec(headers.get("cookie") ?? "")?.[1];
    return cookie ?? null;
}

/**
 * The public address to accept sign-in on for this request: the one it was
 * sent to, when the edge stamped it as such and the gate lets it in - a
 * credential, or the policy. The edge has already refused it when a domain
 * closed it, so that state needs no second look here.
 */
export async function publicIpSignInHosts(request: Request | undefined): Promise<string[]> {
    const stamp = request?.headers.get(PUBLIC_IP_HEADER);
    if (!request || (stamp !== "1" && stamp !== PUBLIC_IP_POLICY_STAMP)) return [];
    const host = publicIpv4Host(request.headers.get("host"));
    if (!host) return [];
    const verdict = await decidePublicIpRequest({
        credential: carriedCredential(request.headers),
        accessToken: null,
        ip: originIp(request.headers),
        userAgent: originUserAgent(request.headers)
    });
    return verdict.action === "pass" ? [host] : [];
}

/**
 * Publish the address's own edge route (`renderPublicIpConfig`) for the current
 * policy. Best-effort like the dashboard route it rides with: a missing dynamic
 * directory (a dev run outside compose) is not an error to report.
 */
export async function syncPublicIpRoute(hasDomain: boolean): Promise<void> {
    const [{ renderPublicIpConfig, PUBLIC_IP_FILE }, { writeDynamicFile }, keep, policy] = await Promise.all([
        import("./public-ip-edge"),
        import("./traefik-dynamic"),
        publicIpKept(),
        publicIpPolicy()
    ]);
    await writeDynamicFile(PUBLIC_IP_FILE, renderPublicIpConfig({ mode: policy.mode, open: publicIpOpen({ hasDomain, keep, mode: policy.mode }) }));
}
