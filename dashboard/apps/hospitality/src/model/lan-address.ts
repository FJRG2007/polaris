/**
 * The venue server's own address on the local network. A till or tablet linked
 * on the public domain stops when the internet does: the name is looked up on
 * public DNS, and its cookie, offline queue and kept pages belong to that name.
 * Linked on the server's LAN address instead (its private IP or `.local` name,
 * served with Polaris's own certificate), it reaches the server with or without
 * internet. Pure: picks those addresses out of what `/api/instance` lists.
 */

const PRIVATE_V4 = [/^10\./, /^192\.168\./, /^172\.(1[6-9]|2\d|3[01])\./, /^169\.254\./];

/** Whether an origin is on the local network: a `.local` name or a private IPv4 address, over https. */
export function isLanOrigin(origin: string): boolean {
    try {
        const { hostname, protocol } = new URL(origin);
        if (protocol !== "https:") return false;
        return hostname.endsWith(".local") || PRIVATE_V4.some((re) => re.test(hostname));
    } catch {
        return false;
    }
}

const isLocalName = (origin: string) => new URL(origin).hostname.endsWith(".local");

/** The LAN origins among an instance's addresses, IPs first (they need no name lookup at all). */
export function lanOrigins(addresses: readonly unknown[]): string[] {
    const lan = [...new Set(addresses.filter((a): a is string => typeof a === "string").map((a) => a.replace(/\/+$/, "")))].filter(isLanOrigin);
    return lan.sort((a, b) => Number(isLocalName(a)) - Number(isLocalName(b)));
}

/** The address a device is left open on, at one origin. */
export function linkAddress(origin: string): string {
    return `${origin}/hospitality-link`;
}
