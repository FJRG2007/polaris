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

/**
 * Whether only the venue's own certificate vouches for an origin: its private IP
 * or `.local` name. The LAN name under the domain is on a public certificate.
 */
export function onVenueCertificate(origin: string): boolean {
    return isLanOrigin(origin) && !LAN_NAME.test(new URL(origin).hostname);
}

/**
 * What the Devices tab can truthfully say about an address, from this browser.
 *
 * - `ok`: it answered as this same Polaris, or this page is open on it.
 * - `other`: something answered, but not this Polaris.
 * - `unreachable`: nothing answered, and a certificate cannot be why - the
 *   address is on a public certificate, or another venue-certificate address
 *   already proved this browser trusts that certificate.
 * - `certificate`: nothing answered, on the venue certificate, and nothing says
 *   this browser trusts it. A browser reports an untrusted certificate exactly
 *   like an address that is not there, so this is "not confirmed", never "not
 *   reached": the address may work perfectly on a device that trusts it.
 */
export type AddressReach = "checking" | "ok" | "other" | "unreachable" | "certificate";

/** What the instance's challenge (`verifyAlternate`) said about one address. */
export type ProbeVerdict =
    | { readonly kind: "same" }
    | { readonly kind: "different" }
    | { readonly kind: "unreachable"; readonly certificate: boolean };

/**
 * Classify every address from the verdicts so far. `here` is the page's own
 * origin, which needs no probe. Pure, so every case is tested without a page.
 */
export function classifyReach(
    origins: readonly string[],
    verdicts: Readonly<Record<string, ProbeVerdict | undefined>>,
    here: string
): Record<string, AddressReach> {
    const trustsVenue =
        (onVenueCertificate(here) && origins.includes(here)) ||
        origins.some((origin) => onVenueCertificate(origin) && verdicts[origin]?.kind === "same");
    const reach: Record<string, AddressReach> = {};
    for (const origin of origins) {
        const verdict = verdicts[origin];
        if (origin === here) reach[origin] = "ok";
        else if (!verdict) reach[origin] = "checking";
        else if (verdict.kind === "same") reach[origin] = "ok";
        else if (verdict.kind === "different") reach[origin] = "other";
        else if (verdict.certificate) reach[origin] = "certificate";
        else reach[origin] = onVenueCertificate(origin) && !trustsVenue ? "certificate" : "unreachable";
    }
    return reach;
}

/**
 * The LAN address a device moves to on its own: one that proved itself, the one
 * on a public certificate first - the browser trusts it with no setup, so the
 * page it lands on is never marked "Not secure" - then the venue-certificate ones
 * in the order given (IPs first, no lookup needed).
 */
export function moveTarget(lan: readonly string[], reach: Readonly<Record<string, AddressReach>>): string | null {
    const proven = lan.filter((origin) => reach[origin] === "ok");
    return proven.find((origin) => !onVenueCertificate(origin)) ?? proven[0] ?? null;
}

/** The address a device is left open on, at one origin. */
export function linkAddress(origin: string): string {
    return `${origin}/hospitality-link`;
}

/** Whether a hostname is a name someone gave this Polaris, not a bare IP address or `localhost`. */
function isDomainName(hostname: string): boolean {
    return hostname !== "localhost" && !hostname.startsWith("[") && !/^\d{1,3}(\.\d{1,3}){3}$/.test(hostname);
}

/**
 * Where a device opened at `here` moves on its own, or null to stay put. A page
 * opened on a domain (the Polaris one or any other the venue reaches it by)
 * stays on that domain: the link, the QR and the device's cookie all keep the
 * address it was opened from. It moves to a proven LAN address only when this
 * device chose the local network, or when it was opened on a bare address with
 * no domain at all - never because a LAN address happens to answer.
 */
export function autoMoveTarget(
    here: string,
    lan: readonly string[],
    reach: Readonly<Record<string, AddressReach>>,
    preferLan: boolean
): string | null {
    if (isLanOrigin(here)) return null;
    let hostname: string;
    try {
        hostname = new URL(here).hostname;
    } catch {
        return null;
    }
    if (!preferLan && isDomainName(hostname)) return null;
    return moveTarget(lan, reach);
}
