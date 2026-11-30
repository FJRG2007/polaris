/**
 * The script nonce of the page this runs on, for a document Polaris writes into
 * a `srcdoc` frame: such a frame inherits the page's script policy (HTML,
 * "policy container"), so its own inline script runs only with the same nonce
 * (lib/integrity/csp). Read from the root layout's scripts through the `nonce`
 * property, the one place a browser still shows it once the page has loaded.
 */
export function pageNonce(): string | undefined {
    if (typeof document === "undefined") return undefined;
    return document.querySelector<HTMLScriptElement>("script[nonce]")?.nonce || undefined;
}
