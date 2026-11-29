/**
 * The venue server's own address on the local network. A till or tablet linked
 * on the public domain stops when the internet does: the name is looked up on
 * public DNS, and its cookie, offline queue and kept pages belong to that name.
 * Linked on the server's LAN address instead (its private IP or `.local` name,
 * served with Polaris's own certificate), it reaches the server with or without
 * internet. Pure: picks those addresses out of what `/api/instance` lists.
 */

const PRIVATE_V4 = [/^10\./, /^192\.168\./, /^172\.(1[6-9]|2\d|3[01])\./, /^169\.254\./];
/** The name Polaris gives its LAN address under the operator's domain (`lan-192-168-1-5.example.com`):
 *  local to the venue, on a public certificate, but looked up on public DNS. */
const LAN_NAME = /^lan-\d{1,3}(-\d{1,3}){3}\./;

/** Whether an origin is on the local network: a `.local` name, a private IPv4 address or the LAN name, over https. */
export function isLanOrigin(origin: string): boolean {
    try {
        const { hostname, protocol } = new URL(origin);
        if (protocol !== "https:") return false;
        return hostname.endsWith(".local") || LAN_NAME.test(hostname) || PRIVATE_V4.some((re) => re.test(hostname));
    } catch {
        return false;
    }
}

/** How far an origin is from working with no internet: an IP needs no lookup, a `.local` name a local one, the LAN name public DNS. */
const lookupCost = (origin: string) => {
    const host = new URL(origin).hostname;
    return LAN_NAME.test(host) ? 2 : host.endsWith(".local") ? 1 : 0;
};

const origins = (addresses: readonly unknown[]) => [...new Set(addresses.filter((a): a is string => typeof a === "string").map((a) => a.replace(/\/+$/, "")))];

/** The LAN origins among an instance's addresses, IPs first (they need no name lookup at all). */
export function lanOrigins(addresses: readonly unknown[]): string[] {
    return origins(addresses)
        .filter(isLanOrigin)
        .sort((a, b) => lookupCost(a) - lookupCost(b));
}

/**
 * The address a device reaches over the internet: the instance's first public
 * https origin (`/api/instance` lists the Polaris domain first), else the page's
 * own origin when that is not a LAN one, else null.
 */
export function internetOrigin(addresses: readonly unknown[], here: string): string | null {
    const isPublic = (o: string) => o.startsWith("https://") && !isLanOrigin(o);
    return origins(addresses).find(isPublic) ?? (isLanOrigin(here) ? null : here);
}

/** The address a device is left open on, at one origin. */
export function linkAddress(origin: string): string {
    return `${origin}/hospitality-link`;
}
