/**
 * The pure half of `lib/access-link`: reading an access link, the header a
 * request carries, and the domain worth offering. No browser APIs, so the unit
 * tests import it as it is.
 */

export const IP_ACCESS_HEADER = "X-Polaris-Ip-Access";
export const IP_ACCESS_PATH = "/api/polaris/ip-access";

export interface AccessLink {
    readonly origin: string;
    readonly token: string;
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
    return TOKEN.test(token) ? { origin: url.origin, token } : null;
}

/** The header a request to `url` carries, or null when nothing is kept for its origin. Pure, for the tests. */
export function ipAccessHeaderFor(url: string, entries: Readonly<Record<string, string>>): Record<string, string> | null {
    let origin: string;
    try {
        origin = new URL(url).origin;
    } catch {
        return null;
    }
    const credential = entries[origin];
    return credential ? { [IP_ACCESS_HEADER]: credential } : null;
}

/** `https://<domain>` when `origin` is a bare IPv4 address and `domain` a public name. Pure, for the tests. */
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

/** Whether a host is a bare IPv4 address. */
export function isIpv4Host(host: string): boolean {
    return IPV4.test(host);
}
