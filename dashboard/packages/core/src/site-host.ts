/**
 * Whether something names a public website, and which host it names.
 *
 * A bare address, a name on the local network (`nas.lan`, `printer.internal`)
 * or a single label is never somebody's public site, and asking for its logo is
 * either pointless or the first step of a request forgery. These refuse the
 * names before anything is resolved; the server's fetch refuses private
 * addresses on its own.
 *
 * Pure and shared, so the dashboard, its server and the browser extension all
 * answer the same way.
 */

/** Names that only ever resolve inside a network. */
const PRIVATE_SUFFIXES = ["localhost", "local", "lan", "internal", "home.arpa", "home", "corp"];

/**
 * Whether a host name could be a public website's.
 *
 * Only names: an IPv4 or IPv6 address, a single label and anything under a
 * suffix that never leaves a network are refused, so neither a screen nor the
 * server spends a request on one.
 */
export function isPublicSite(host: string): boolean {
    const name = host.trim().toLowerCase();
    if (name.length === 0 || name.length > 253) return false;
    if (/^[\d.]+$/.test(name) || name.includes(":") || name.startsWith("[")) return false;
    if (!/^[a-z0-9.-]+$/.test(name)) return false;
    if (!name.includes(".")) return false;
    if (name.startsWith(".") || name.endsWith(".") || name.includes("..")) return false;
    return !PRIVATE_SUFFIXES.some((suffix) => name === suffix || name.endsWith(`.${suffix}`));
}

/**
 * The public host something names, or null when it names none.
 *
 * Takes what screens actually hold: `https://www.brand.example/es/login`, `www.brand.example`,
 * `Brand.example:443`, `ana@mail.example.com`. A scheme other than http(s) - an Android
 * app id, an `ssh://` target - names no website. Internationalized names come
 * back in their ASCII form, which is the one a fetch and a cache key both need.
 */
export function siteHost(input: string): string | null {
    const text = input.trim().toLowerCase();
    if (!text) return null;
    const hasScheme = /^[a-z][a-z0-9+.-]*:\/\//.test(text);
    // An email address reads as `user@host` after a scheme, so `URL` hands back
    // the host part of an address and of a link alike.
    let url: URL;
    try {
        url = new URL(hasScheme ? text : `https://${text}`);
    } catch {
        return null;
    }
    if (url.protocol !== "http:" && url.protocol !== "https:") return null;
    const host = url.hostname.replace(/\.$/, "");
    return isPublicSite(host) ? host : null;
}

/**
 * The first public host among several addresses, or null when none names one.
 *
 * For a saved login with more than one website: its logo is the first site that
 * can actually have one. A login saved for a server's bare address and for the
 * name it is reached by (`https://203.0.113.10/` and `https://example.com/`)
 * used to be drawn from the address alone, which is refused before anything is
 * asked, so the name that does carry a logo was never consulted.
 */
export function firstSiteHost(sites: readonly string[]): string | null {
    for (const site of sites) {
        const host = siteHost(site);
        if (host) return host;
    }
    return null;
}
