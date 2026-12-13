/**
 * The cookie that says which browser a session lives in.
 *
 * Every account signed in on one browser profile shares its cookie jar, and so
 * this one random value: the middleware hands it out on the first screen a
 * browser loads without it, HttpOnly, never readable by a script. The session
 * guard records it on each session only as an HMAC (`./device-key`
 * `requestDeviceMarks`), which is what lets "this device was lost" on one
 * account reach the other accounts on the same browser - and only those: a
 * session elsewhere never presented this value, so it cannot carry its HMAC.
 *
 * Edge-safe: the middleware imports it, so nothing here may use Node's crypto.
 */

import {
    HOST_PREFIX,
    SECURE_PREFIX,
    cookieStem,
    type CookieTransport
} from "@polaris/core/host-cookies";

/** The cookie's stem (`@polaris/core/host-cookies` puts it on the wire). */
export const BROWSER_MARK_COOKIE = "polaris.browser_mark";

/** 32 random bytes, base64url without padding. */
export const BROWSER_MARK_PATTERN = /^[A-Za-z0-9_-]{43}$/;

/** As long as browsers keep a cookie (they cap it at 400 days); renewed by nothing. */
export const BROWSER_MARK_MAX_AGE_S = 400 * 24 * 60 * 60;

/** A new mark: 32 bytes from the platform's secure random source. */
export function newBrowserMark(): string {
    const bytes = crypto.getRandomValues(new Uint8Array(32));
    let binary = "";
    for (const byte of bytes) binary += String.fromCharCode(byte);
    return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/** The mark a value is, or null when it is not one this module made. */
export function readBrowserMark(value: string | null | undefined): string | null {
    return value && BROWSER_MARK_PATTERN.test(value) ? value : null;
}

function prefixRank(name: string): number {
    const lower = name.toLowerCase();
    if (lower.startsWith(HOST_PREFIX.toLowerCase())) return 3;
    if (lower.startsWith(SECURE_PREFIX.toLowerCase())) return 2;
    return 1;
}

/**
 * The value a raw Cookie header carries for one of this host's own cookies,
 * under a name only this host can have set on this transport, or null. Over
 * HTTPS that is the `__Host-` name alone: a sibling host can plant any other.
 * The strongest name wins; `read` says which values count.
 */
export function heldOwnCookie(
    header: string | null | undefined,
    stem: string,
    transport: CookieTransport,
    read: (value: string) => string | null
): string | null {
    const required = transport.https ? 3 : transport.secureFallback ? 2 : 1;
    let best: { rank: number; value: string } | null = null;
    for (const part of (header ?? "").split(";")) {
        const eq = part.indexOf("=");
        if (eq <= 0) continue;
        const name = part.slice(0, eq).trim();
        if (cookieStem(name) !== stem) continue;
        const rank = prefixRank(name);
        const value = read(part.slice(eq + 1).trim());
        if (value && rank >= required && (!best || rank > best.rank)) best = { rank, value };
    }
    return best?.value ?? null;
}

/**
 * The mark a raw Cookie header carries under a name only this host can have set
 * on this transport, or null. The mark is new, so there is no old name to carry
 * over.
 */
export function heldBrowserMark(
    header: string | null | undefined,
    transport: CookieTransport
): string | null {
    return heldOwnCookie(header, BROWSER_MARK_COOKIE, transport, readBrowserMark);
}
