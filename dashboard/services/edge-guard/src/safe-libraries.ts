/**
 * Pages that still load a script from a host known to have served malware get it from a
 * safe copy instead.
 *
 * One host today: polyfill.io changed hands in 2024 and began redirecting the visitors of
 * the sites that used it. The replacement is the copy Cloudflare keeps for exactly this,
 * at the same address under its own name.
 *
 * A page whose own policy names where scripts may come from is left alone unless that
 * policy already admits the replacement: swapping it would only trade one script that does
 * not load for another.
 */

const SAFE_HOST = "cdnjs.cloudflare.com";
const UNSAFE = /(<(?:script|link)\b[^>]*?\b(?:src|href)\s*=\s*["']?)(?:https?:)?\/\/(?:cdn\.)?polyfill\.io\//gi;

/** Whether the page's policy lets the replacement run. */
function policyAllows(policy: string | undefined): boolean {
    if (!policy) return true;
    return !/(?:script-src|default-src)/i.test(policy) || policy.includes(SAFE_HOST);
}

export function replaceUnsafeLibraries(
    html: string,
    policy: string | undefined
): { readonly html: string; readonly replaced: number } {
    if (!policyAllows(policy)) return { html, replaced: 0 };
    let replaced = 0;
    const out = html.replace(UNSAFE, (_whole, before: string) => {
        replaced += 1;
        return `${before}https://${SAFE_HOST}/polyfill/`;
    });
    return { html: out, replaced };
}
