/**
 * Which site a logo is asked of, from whatever a screen holds: a saved login's
 * address, a bare host somebody typed, or a sender's email address.
 *
 * Two questions, both pure so a browser and the server answer them the same way.
 *
 * **Is this a public site at all?** A bare address, a name on the local network
 * (`nas.lan`, `printer.internal`) or a single label is never somebody's public
 * site, and asking for its logo is either pointless or the first step of a
 * request forgery. The server's fetch refuses private addresses on its own; this
 * refuses the names before anything is resolved, and it is what a screen checks
 * before it asks at all.
 *
 * **Which hosts carry its mark?** Almost nobody sends from the domain their logo
 * is on. Apple's receipts come from `email.apple.com`, a shop's from
 * `mail.shopify.com`, a bank's from `notifications.<bank>.com` - and none of
 * those subdomains has a favicon, because nothing is served from them at all.
 * Asking only the exact host is why a mailbox full of household names showed
 * initials.
 *
 * So the host is tried, then what it belongs to, then that domain's `www`. What
 * it belongs to is the awkward part: `apple.com` from `email.apple.com` is two
 * labels, and `bbc.co.uk` from `mail.bbc.co.uk` is three - the answer depends on
 * a list of public suffixes that is thousands of entries long and changes every
 * month, and shipping a copy of it here to fetch a favicon would be absurd.
 *
 * The compromise is stated rather than hidden: the well-known two-part suffixes
 * are listed, and everything else is treated as one label. Getting it wrong
 * costs one request that answers 404 or a mark that belongs to somebody else's
 * site - so the walk stops at three candidates, and never asks a bare public
 * suffix like `co.uk`, which is the one wrong answer that would be somebody
 * else's logo on every British sender in the list.
 *
 * The `www` is not redundant. A domain whose real site lives on `www` commonly
 * answers its bare form with a marketing page that has no 404 at all: LinkedIn
 * serves `linkedin.com/favicon.ico` as HTML with a 200, so the exact host looked
 * like it had a mark and the mark was a web page. Asking `www.linkedin.com`
 * afterwards is what puts their logo in the list.
 *
 * Not `baseDomain` from `@polaris/core`, on purpose: that one decides which
 * saved logins autofill offers on a page, where over-matching hands a password
 * to the wrong site, so it errs the other way and must stay as it is.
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
 * name it is reached by (`https://203.0.113.10/` and `https://example.onpolaris.app/`)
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

/**
 * The second-level suffixes worth knowing, by their top level.
 *
 * Not the whole list - that is the point. These are the ones a mailbox actually
 * meets: the country registries that put everybody under `co`, `com`, `net`,
 * `org`, `edu`, `gov` or `ac`.
 */
const SECOND_LEVEL = new Set([
    "co",
    "com",
    "net",
    "org",
    "edu",
    "ac",
    "gov",
    "mil",
    "or",
    "ne",
    "in",
    "gob"
]);

/** Country top levels, which are the only ones a second-level suffix sits
 *  under. A two-letter top level is a country by definition, and `.com.com` is
 *  not a thing. */
function isCountry(label: string): boolean {
    return label.length === 2;
}

/**
 * The domain a mark would actually be published on, or null when the host is
 * already it.
 *
 * `email.apple.com` -> `apple.com`. `mail.bbc.co.uk` -> `bbc.co.uk`. `apple.com`
 * and `bbc.co.uk` themselves -> null, because there is nothing above them worth
 * asking: the next step up is a public suffix, and whatever a registry serves on
 * its own front page is not this sender's logo.
 */
export function baseDomain(host: string): string | null {
    const labels = host.trim().toLowerCase().split(".").filter(Boolean);
    if (labels.length < 3) return null;

    const top = labels.at(-1) ?? "";
    const second = labels.at(-2) ?? "";
    const keep = isCountry(top) && SECOND_LEVEL.has(second) ? 3 : 2;
    if (labels.length <= keep) return null;
    return labels.slice(-keep).join(".");
}

/** Every site worth asking for one sender's mark, best first and never more than
 *  three: each one is a request to somebody else's server, and a fourth would be
 *  asking a registry for a logo. */
export function markDomains(host: string): string[] {
    const cleaned = host.trim().toLowerCase();
    if (!cleaned.includes(".")) return [];
    const base = baseDomain(cleaned);
    const canonical = base ?? cleaned;
    // A Set because the two rules meet on a host that is already a `www`:
    // `www.example.com` belongs to `example.com`, whose `www` is where it
    // started.
    const hosts = new Set([cleaned, canonical, `www.${canonical}`]);
    return [...hosts];
}
