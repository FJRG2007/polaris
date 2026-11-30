/**
 * The strict Content-Security-Policy (docs/integrity.md): scripts run only when
 * they carry this response's nonce or were loaded by one that did
 * (`'strict-dynamic'`), so a script injected into a page - by a proxy, by a
 * changed file, by markup that slipped through - does not run. Follows
 * web.dev/articles/strict-csp and the W3C CSP Level 3 and Trusted Types drafts.
 *
 * Sent report-only for now. Next.js puts the nonce on its own scripts when it
 * finds one in the request's policy header (app-render reads
 * `content-security-policy-report-only` as well), and the root layout puts it on
 * its two inline scripts (`x-nonce`). What still stands between this and
 * enforcing it: a `srcdoc` frame inherits the policy of the page that draws it
 * (HTML, "policy container"), and the code runner and page preview
 * (`lib/code-run`) run code there that no nonce can cover - `eval` on a Worker,
 * inline scripts of the reader's own page. Those move to a frame served with a
 * policy of its own first. The reports (`/api/csp-report`, Management >
 * Security) say whether anything else does.
 *
 * Trusted Types (`require-trusted-types-for 'script'`) is report-only too: the
 * office editors and the rich-text editor write markup through sinks of their
 * own, and those reports are how they are found.
 */

export const CSP_REPORT_PATH = "/api/csp-report";
/** The Reporting API group (`Reporting-Endpoints`) the policy reports to. */
export const CSP_REPORT_GROUP = "csp";
/** Request header the middleware hands the nonce to the root layout under. */
export const NONCE_HEADER = "x-nonce";

/**
 * Run before any chunk: Zod 4 decides whether it may compile its parsers by
 * calling `Function("")` once, and although it catches the refusal, the browser
 * still reports it as a blocked `eval` - the only `eval` the reports showed.
 * `jitless` skips that probe (zod `v4/core/util.js`, `allowsEval`). Zod keeps
 * its configuration on `globalThis.__zod_globalConfig` and reuses an existing
 * object, so this has to add to it, never replace it.
 */
export const ZOD_JITLESS_SCRIPT =
    "(function(g){g.__zod_globalConfig=g.__zod_globalConfig||{};g.__zod_globalConfig.jitless=true})(globalThis);";

/** A fresh nonce for one response: 128 random bits, base64. */
export function cspNonce(): string {
    const bytes = crypto.getRandomValues(new Uint8Array(16));
    let binary = "";
    for (const byte of bytes) binary += String.fromCharCode(byte);
    return btoa(binary);
}

const reporting = [`report-uri ${CSP_REPORT_PATH}`, `report-to ${CSP_REPORT_GROUP}`];

/**
 * The script policy. `https:` is only a fallback for a browser without
 * `'strict-dynamic'` (CSP Level 2), which ignores it otherwise; there is no
 * `'unsafe-inline'` and no `'unsafe-eval'`. `'wasm-unsafe-eval'` lets
 * WebAssembly compile (the MLS binding, noise suppression) without letting
 * JavaScript `eval`.
 */
export function strictCsp(nonce: string): string {
    return [
        `script-src 'nonce-${nonce}' 'strict-dynamic' 'wasm-unsafe-eval' https:`,
        "object-src 'none'",
        "base-uri 'none'",
        ...reporting
    ].join("; ");
}

/** Trusted Types for script sinks, report-only (see the top of this file). */
export function trustedTypesCsp(): string {
    return ["require-trusted-types-for 'script'", ...reporting].join("; ");
}

/**
 * The headers a page is served with. Report-only carries both policies in one
 * header, comma-separated: a browser applies each policy in the list on its
 * own (CSP3, "parse a serialized CSP list"). The endpoint is a path: a browser
 * resolves it against the page's own address (Reporting API, "process reporting
 * endpoints"; WPT reporting/document-reporting-path-absolute), while the server
 * behind the edge does not know the public host - Next.js names it `localhost`.
 */
export function pagePolicyHeaders(nonce: string): ReadonlyArray<readonly [string, string]> {
    return [
        ["Content-Security-Policy-Report-Only", `${strictCsp(nonce)}, ${trustedTypesCsp()}`],
        ["Reporting-Endpoints", `${CSP_REPORT_GROUP}="${CSP_REPORT_PATH}"`]
    ];
}
