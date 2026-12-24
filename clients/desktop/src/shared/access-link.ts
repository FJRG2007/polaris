/**
 * An access link pasted as the address of a Polaris.
 *
 * A Polaris with no domain yet is reached on its server's bare public IP, and
 * that address refuses anything that does not carry an access credential. An
 * administrator creates an access link for it in Admin > Domains:
 *
 *     https://203.0.113.10/oauth/setup?access=<token>&ca=<sha256>
 *
 * Pasted into the address field, it is read as the address (the origin) plus
 * the token, which the app exchanges for the credential it then sends with
 * every request to that address as `X-Polaris-Ip-Access` - the same value a
 * browser keeps as a cookie. `ca` is the fingerprint of the instance's local
 * CA: the address only has the certificate that CA issued, and the link, which
 * came from a signed-in administrator, is what vouches for it (`local-ca-pin`).
 *
 * The extension keeps its own copy (`apps/extension/src/lib/access-link.ts`):
 * the two are built and shipped apart. Keep them in step.
 */

import { z } from "zod";

/** The header the credential travels in. */
export const IP_ACCESS_HEADER = "X-Polaris-Ip-Access";
/** Where the token is exchanged, and where the domain is asked for later. */
export const IP_ACCESS_PATH = "/api/polaris/ip-access";

export interface AccessLink {
    /** `https://<address>[:port]`, the address to save. */
    readonly origin: string;
    /** The link's token, exchanged once for the credential. */
    readonly token: string;
    /** The local CA's SHA-256, lowercase hex, when the link carries one. */
    readonly ca: string | null;
}

const TOKEN = /^a1\.\d{1,15}\.\d{1,15}\.[A-Za-z0-9_-]{8,32}\.[A-Za-z0-9_-]{43}$/;
const IPV4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/;

/** The text as an access link, or null when it is anything else - an address included. */
export function parseAccessLink(raw: string): AccessLink | null {
    let url: URL;
    try {
        url = new URL(raw.trim());
    } catch {
        return null;
    }
    if (url.protocol !== "https:" || url.username || url.password || url.pathname !== "/oauth/setup") return null;
    const octets = IPV4.exec(url.hostname)?.slice(1).map(Number);
    if (!octets || octets.some((octet) => octet > 255)) return null;
    const token = url.searchParams.get("access") ?? "";
    if (!TOKEN.test(token)) return null;
    const ca = (url.searchParams.get("ca") ?? "").toLowerCase();
    return { origin: url.origin, token, ca: /^[0-9a-f]{64}$/.test(ca) ? ca : null };
}

/** What `POST /api/polaris/ip-access` answers. */
export const redeemReplySchema = z.object({ credential: z.string().min(1).max(512) });
/** What `GET /api/polaris/ip-access` answers. */
export const domainReplySchema = z.object({ domain: z.string().trim().max(253).nullable() });

/** The credential kept for each address, and its CA when the link carried one. */
export type IpAccessEntries = Readonly<Record<string, { readonly credential: string; readonly ca: string | null; }>>;

/** The header a request to `url` carries, or null when nothing is kept for its origin. */
export function ipAccessHeaderFor(url: string, entries: IpAccessEntries): Record<string, string> | null {
    let origin: string;
    try {
        origin = new URL(url).origin;
    } catch {
        return null;
    }
    const entry = entries[origin];
    return entry ? { [IP_ACCESS_HEADER]: entry.credential } : null;
}

/**
 * The domain to offer instead of `origin`: only when `origin` is a bare IPv4
 * address and the instance answered with a public name of its own.
 */
export function domainToOffer(origin: string, domain: string | null | undefined): string | null {
    if (!domain) return null;
    let host: string;
    try {
        host = new URL(origin).hostname;
    } catch {
        return null;
    }
    if (!IPV4.test(host)) return null;
    const name = domain.trim().toLowerCase().replace(/\.$/, "");
    if (!/^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/.test(name) || IPV4.test(name)) return null;
    return `https://${name}`;
}

/**
 * The pin scope for one host reached by an access link: that host only, and the
 * CA its link named. Null when nothing kept names this host with a CA. Shaped
 * like `local-ca-pin`'s `PinScope`, so `verifyDecision` checks it the same way.
 */
export function ipAccessPinScope(hostname: string, entries: IpAccessEntries): { hosts: string[]; pins: string[] } | null {
    const host = hostname.toLowerCase();
    const pins = Object.entries(entries).flatMap(([origin, entry]) => {
        try {
            return entry.ca && new URL(origin).hostname === host ? [entry.ca] : [];
        } catch {
            return [];
        }
    });
    return pins.length > 0 ? { hosts: [host], pins } : null;
}
