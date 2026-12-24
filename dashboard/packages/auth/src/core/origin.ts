/**
 * Where a request may come from and where it may send the browser next, with
 * the rules every installed Polaris already enforces:
 *
 * - A state-changing request (anything but GET, HEAD and OPTIONS) that carries
 *   a cookie must name a trusted origin in `Origin`, or failing that `Referer`.
 *   A missing or `null` one is refused, except `Origin: null` on a same-origin
 *   fetch, which is checked as the request's own origin.
 * - A sign-in form posted with no cookie yet is checked from its fetch
 *   metadata: a cross-site navigation is refused outright, and anything that
 *   carries metadata, an `Origin` or a `Referer` must be trusted.
 * - `callbackURL`, `redirectTo`, `errorCallbackURL` and `newUserCallbackURL`
 *   must be a trusted origin or a safe path on this one.
 *
 * Trusted origins are the app URL's origin followed by the configured list,
 * matched exactly, or by `*` and `?` where a pattern uses them.
 */

import { isIPv4 } from "node:net";
import { AuthError, ERROR_CODES } from "./errors.js";

const CONTROL_CHARACTER = /[\u0000-\u001f\u007f-\u009f]/;
const RELATIVE_BASE = "https://relative.invalid";
const ENCODED_PATH_SEPARATOR = /%2[fF]|%5[cC]/;
const IP_WILDCARD_HOST = /^(?=.*\d)[\d*?.]+$/;
const REGEXP_SPECIAL = new Set("-^$+.()|[]{}*?\\");

function originOf(url: string): string | null {
    try {
        const origin = new URL(url).origin;
        return origin === "null" ? null : origin;
    } catch {
        return null;
    }
}

function protocolOf(url: string): string | null {
    try {
        return new URL(url).protocol;
    } catch {
        return null;
    }
}

function hostOf(url: string): string | null {
    try {
        return new URL(url).host;
    } catch {
        return null;
    }
}

/** A `*`/`?` pattern over the whole string: `*` any run, `?` one character, `\` escapes. */
function wildcard(pattern: string): (sample: string) => boolean {
    let source = "";
    for (let i = 0; i < pattern.length; i += 1) {
        const char = pattern[i]!;
        if (char === "\\") {
            if (i < pattern.length - 1) {
                const next = pattern[i + 1]!;
                source += REGEXP_SPECIAL.has(next) ? `\\${next}` : next;
                i += 1;
            }
        } else if (char === "?") source += ".";
        else if (char === "*") source += ".*?";
        else source += REGEXP_SPECIAL.has(char) ? `\\${char}` : char;
    }
    const expression = new RegExp(`^${source}$`);
    return (sample) => expression.test(sample);
}

/** A host pattern made only of digits, dots and wildcards admits only an IPv4 address. */
function allowedIPv4Host(patternAuthority: string, authority: string): boolean {
    const [patternHost = ""] = patternAuthority.split(":");
    if (!IP_WILDCARD_HOST.test(patternHost)) return true;
    const [host = ""] = authority.split(":");
    return isIPv4(host);
}

function resolvePath(path: string): string {
    let decoded = path;
    try {
        decoded = decodeURIComponent(path);
    } catch {
        // Kept as written when it does not decode.
    }
    const segments: string[] = [];
    for (const segment of decoded.split("/")) {
        if (segment === "..") segments.pop();
        else if (segment !== "." && segment !== "") segments.push(segment);
    }
    return segments.length > 0 ? `/${segments.join("/")}` : "";
}

/** Scheme, authority and resolved path of a non-HTTP origin, by plain string work. */
function customOrigin(value: string, wildcardPattern = false) {
    if (CONTROL_CHARACTER.test(value)) return null;
    const schemeEnd = value.indexOf(":");
    if (schemeEnd <= 0) return null;
    const scheme = value.slice(0, schemeEnd).toLowerCase();
    let rest = value.slice(schemeEnd + 1);
    let authority = "";
    if (rest.startsWith("//")) {
        rest = rest.slice(2);
        const end = rest.search(wildcardPattern ? /[/#]/ : /[/?#]/);
        if (end === -1) {
            authority = rest;
            rest = "";
        } else {
            authority = rest.slice(0, end);
            rest = rest.slice(end);
        }
    }
    const pathEnd = rest.search(wildcardPattern ? /#/ : /[?#]/);
    return {
        scheme,
        authority: authority.toLowerCase(),
        path: resolvePath(pathEnd === -1 ? rest : rest.slice(0, pathEnd))
    };
}

/** A path on this origin that no browser or router could read as another host. */
function safeRelative(value: string): boolean {
    if (
        !value.startsWith("/") ||
        value.startsWith("//") ||
        value.includes("\\") ||
        CONTROL_CHARACTER.test(value)
    )
        return false;
    const pathEnd = value.search(/[?#]/);
    const path = pathEnd === -1 ? value : value.slice(0, pathEnd);
    if (ENCODED_PATH_SEPARATOR.test(path)) return false;
    try {
        return new URL(value, RELATIVE_BASE).origin === RELATIVE_BASE;
    } catch {
        return false;
    }
}

export interface OriginMatchOptions {
    readonly allowRelativePaths?: boolean;
}

/** Whether `url` is covered by the trusted origin or pattern `pattern`. */
export function matchesOrigin(url: string, pattern: string, options?: OriginMatchOptions): boolean {
    if (url.startsWith("/")) return options?.allowRelativePaths === true && safeRelative(url);
    const hasWildcard = pattern.includes("*") || pattern.includes("?");
    if (hasWildcard && !pattern.includes("://")) {
        const host = hostOf(url);
        if (!host) return false;
        return wildcard(pattern)(host) && allowedIPv4Host(pattern, host);
    }
    const protocol = protocolOf(url);
    if (protocol === "http:" || protocol === "https:" || !protocol) {
        if (!hasWildcard) return pattern === originOf(url);
        const origin = originOf(url);
        if (origin === null || !wildcard(pattern)(origin)) return false;
        return allowedIPv4Host(
            pattern.slice(pattern.indexOf("://") + 3),
            origin.slice(origin.indexOf("://") + 3)
        );
    }
    const parsed = customOrigin(url);
    const parsedPattern = customOrigin(pattern, hasWildcard);
    if (!parsed || !parsedPattern || parsed.scheme !== parsedPattern.scheme) return false;
    if (hasWildcard) {
        if (parsed.authority.includes("@")) return false;
        if (
            parsedPattern.authority &&
            !(
                wildcard(parsedPattern.authority)(parsed.authority) &&
                allowedIPv4Host(parsedPattern.authority, parsed.authority)
            )
        )
            return false;
        return !parsedPattern.path || wildcard(parsedPattern.path)(parsed.path || "/");
    }
    if (parsedPattern.authority && parsed.authority !== parsedPattern.authority) return false;
    if (!parsedPattern.path) return true;
    return parsed.path === parsedPattern.path || parsed.path.startsWith(`${parsedPattern.path}/`);
}

export type TrustedOriginsSource =
    readonly string[] | ((request: Request | undefined) => Promise<readonly string[]>);

/** The app URL's origin, then the configured list, for one request. */
export async function trustedOriginsFor(
    appUrl: string,
    configured: TrustedOriginsSource | undefined,
    request?: Request
): Promise<string[]> {
    const list = [new URL(appUrl).origin];
    if (Array.isArray(configured)) list.push(...configured);
    else if (typeof configured === "function") list.push(...(await configured(request)));
    return list.filter(Boolean);
}

export function isTrustedOrigin(
    trusted: readonly string[],
    url: string,
    options?: OriginMatchOptions
): boolean {
    return trusted.some((origin) => matchesOrigin(url, origin, options));
}

export interface OriginCheckInput {
    readonly request: Request | undefined;
    readonly trustedOrigins: readonly string[];
    /** Off only where the environment says so (see `defaultSkipOriginCheck`). */
    readonly skip: boolean;
}

/**
 * The library this replaces skips every origin and callback check when
 * `NODE_ENV` is `test` (or `TEST` is set) and nothing says otherwise; kept,
 * so a test suite that relied on it is unchanged. Never true in production.
 */
export function defaultSkipOriginCheck(env: NodeJS.ProcessEnv = process.env): boolean {
    const node = env.NODE_ENV ?? "development";
    return node === "test" || (env.TEST ? env.TEST !== "false" : false);
}

/** The `Origin`/`Referer` check, for a request that carries a cookie or when forced. */
export function validateOrigin(input: OriginCheckInput, force = false): void {
    const request = input.request;
    if (!request || input.skip) return;
    const headers = request.headers;
    const origin = headers.get("origin");
    const claimed = origin || headers.get("referer") || "";
    if (!(force || headers.has("cookie"))) return;
    const inferred =
        origin === "null" && headers.get("sec-fetch-site") === "same-origin"
            ? originOf(request.url)
            : null;
    const checked = inferred ?? claimed;
    if (!checked || checked === "null") {
        throw AuthError.of("FORBIDDEN", ERROR_CODES.MISSING_OR_NULL_ORIGIN);
    }
    if (!input.trustedOrigins.some((trusted) => matchesOrigin(checked, trusted))) {
        throw AuthError.of("FORBIDDEN", ERROR_CODES.INVALID_ORIGIN);
    }
}

const CALLBACK_ERRORS = {
    callbackURL: ERROR_CODES.INVALID_CALLBACK_URL,
    redirectURL: ERROR_CODES.INVALID_REDIRECT_URL,
    errorCallbackURL: ERROR_CODES.INVALID_ERROR_CALLBACK_URL,
    newUserCallbackURL: ERROR_CODES.INVALID_NEW_USER_CALLBACK_URL
} as const;

export type CallbackLabel = keyof typeof CALLBACK_ERRORS;

/** A redirect target from the request: a trusted origin or a safe path, or refused. */
export function validateCallback(
    trusted: readonly string[],
    url: unknown,
    label: CallbackLabel,
    requireString = true
): void {
    if (!url) return;
    if (requireString && typeof url !== "string") {
        throw new AuthError("BAD_REQUEST", { message: `Invalid ${label}: expected a string` });
    }
    if (!isTrustedOrigin(trusted, url as string, { allowRelativePaths: true })) {
        throw AuthError.of("FORBIDDEN", CALLBACK_ERRORS[label]);
    }
}

type Fields = Record<string, unknown> | undefined;

/** The check every state-changing request goes through before its endpoint. */
export function checkRequestOrigin(
    input: OriginCheckInput & {
        readonly method: string;
        readonly body: unknown;
        readonly query: Fields;
    }
): void {
    const method = input.request?.method;
    if (method === "GET" || method === "OPTIONS" || method === "HEAD" || !input.request) return;
    validateOrigin(input);
    if (input.skip) return;
    const body = (input.body ?? undefined) as Fields;
    const callbackURL = body?.callbackURL || input.query?.callbackURL;
    if (callbackURL) validateCallback(input.trustedOrigins, callbackURL, "callbackURL");
    if (body?.redirectTo) validateCallback(input.trustedOrigins, body.redirectTo, "redirectURL");
    if (body?.errorCallbackURL)
        validateCallback(input.trustedOrigins, body.errorCallbackURL, "errorCallbackURL");
    if (body?.newUserCallbackURL)
        validateCallback(input.trustedOrigins, body.newUserCallbackURL, "newUserCallbackURL");
}

/** The sign-in form check, for a first sign-in that has no cookie to be checked by. */
export function checkFormOrigin(input: OriginCheckInput): void {
    const request = input.request;
    if (!request || input.skip) return;
    const headers = request.headers;
    if (headers.has("cookie")) return validateOrigin(input);
    const site = headers.get("Sec-Fetch-Site");
    const mode = headers.get("Sec-Fetch-Mode");
    const dest = headers.get("Sec-Fetch-Dest");
    if (site?.trim() || mode?.trim() || dest?.trim()) {
        if (site === "cross-site" && mode === "navigate") {
            throw AuthError.of("FORBIDDEN", ERROR_CODES.CROSS_SITE_NAVIGATION_LOGIN_BLOCKED);
        }
        return validateOrigin(input, true);
    }
    if (headers.get("origin") || headers.get("referer")) return validateOrigin(input, true);
}

/** One endpoint's own redirect targets (a value or a list), each a callback URL. */
export function checkCallbacks(input: OriginCheckInput, value: unknown): void {
    if (!input.request || input.skip) return;
    for (const url of Array.isArray(value) ? value : [value]) {
        validateCallback(input.trustedOrigins, url, "callbackURL", false);
    }
}
