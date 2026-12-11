/**
 * Cookies the way every installed Polaris already reads and writes them, from
 * the inside of the boundary (`wire.ts` renames them for the transport): bare
 * `polaris.<stem>` names, `SameSite=Lax`, `HttpOnly`, `Path=/`, and signed
 * values written `encodeURIComponent(value + "." + tag)`.
 *
 * Two parsers, on purpose. An endpoint reads its request through
 * `readRequestCookies`: the first cookie of a name wins and anything is
 * accepted. Polaris's own helpers read through `parseCookieHeader`: the last
 * cookie of a name wins, and a name or value outside the RFC character sets is
 * dropped. Both behaviors are what existing code and its tests rely on.
 */

import { AUTH_COOKIE_PREFIX } from "@polaris/core/host-cookies";
import { HMAC_SHA256_BASE64, verifyMac, type MacScheme } from "./signing.js";

export const SECURE_COOKIE_PREFIX = "__Secure-";
export const HOST_COOKIE_PREFIX = "__Host-";

/** The longest lifetime a browser honors (RFC 6265bis), in seconds. */
const MAX_COOKIE_SECONDS = 34_560_000;

/** Schemes a signed cookie is accepted in; the first is the one written. */
export const COOKIE_MAC_SCHEMES: readonly MacScheme[] = [HMAC_SHA256_BASE64];

export interface CookieOptions {
    maxAge?: number;
    expires?: Date;
    domain?: string;
    path?: string;
    secure?: boolean;
    httpOnly?: boolean;
    sameSite?: "lax" | "strict" | "none" | "Lax" | "Strict" | "None";
    partitioned?: boolean;
}

function decodeIfEscaped(text: string): string {
    if (!text.includes("%")) return text;
    try {
        return decodeURIComponent(text);
    } catch {
        return text;
    }
}

/** The Cookie header as an endpoint sees it: first occurrence of a name wins. */
export function readRequestCookies(header: string): Map<string, string> {
    const cookies = new Map<string, string>();
    let index = 0;
    while (index < header.length) {
        const equals = header.indexOf("=", index);
        if (equals === -1) break;
        let end = header.indexOf(";", index);
        if (end === -1) end = header.length;
        else if (end < equals) {
            index = header.lastIndexOf(";", equals - 1) + 1;
            continue;
        }
        const name = header.slice(index, equals).trim();
        if (!cookies.has(name)) {
            let value = header.slice(equals + 1, end).trim();
            if (value.codePointAt(0) === 34) value = value.slice(1, -1);
            cookies.set(name, decodeIfEscaped(value));
        }
        index = end + 1;
    }
    return cookies;
}

const NAME_CHARACTERS =
    /^[\x21\x23-\x27\x2A\x2B\x2D\x2E\x30-\x39\x41-\x5A\x5E\x5F\x60\x61-\x7A\x7C\x7E]+$/;
const VALUE_CHARACTERS = /^[\x20\x21\x23-\x3A\x3C-\x5B\x5D-\x7E]*$/;

function unquote(value: string): string {
    if (value.length < 2 || !value.startsWith('"') || !value.endsWith('"')) return value;
    return value.slice(1, -1);
}

/** Trims spaces and tabs only, so a CR or LF stays and fails the value check. */
function trimSpaceAndTab(text: string): string {
    let start = 0;
    let end = text.length;
    while (start < end && (text.charCodeAt(start) === 32 || text.charCodeAt(start) === 9)) start++;
    while (end > start && (text.charCodeAt(end - 1) === 32 || text.charCodeAt(end - 1) === 9))
        end--;
    return text.slice(start, end);
}

/** The Cookie header as Polaris's helpers read it: strict, last occurrence wins. */
export function parseCookieHeader(header: string): Map<string, string> {
    const cookies = new Map<string, string>();
    if (header.length < 2) return cookies;
    for (const chunk of header.split(";")) {
        const equals = chunk.indexOf("=");
        if (equals === -1) continue;
        const name = trimSpaceAndTab(chunk.slice(0, equals));
        const value = unquote(trimSpaceAndTab(chunk.slice(equals + 1)));
        if (NAME_CHARACTERS.test(name) && VALUE_CHARACTERS.test(value))
            cookies.set(name, decodeIfEscaped(value));
    }
    return cookies;
}

/** Splits Set-Cookie lines a runtime joined with commas, sparing `Expires` dates. */
export function splitSetCookieHeader(header: string): string[] {
    if (!header) return [];
    const lines: string[] = [];
    let start = 0;
    let i = 0;
    while (i < header.length) {
        if (header[i] === ",") {
            let j = i + 1;
            while (j < header.length && header[j] === " ") j++;
            while (j < header.length && header[j] !== "=" && header[j] !== ";" && header[j] !== ",")
                j++;
            if (j < header.length && header[j] === "=") {
                const part = header.slice(start, i).trim();
                if (part) lines.push(part);
                start = i + 1;
                while (start < header.length && header[start] === " ") start++;
                i = start;
                continue;
            }
        }
        i++;
    }
    const last = header.slice(start).trim();
    if (last) lines.push(last);
    return lines;
}

/** A Set-Cookie line's attributes, keyed in lower case. */
export interface SetCookieAttributes {
    value: string;
    "max-age"?: number;
    expires?: Date;
    domain?: string;
    path?: string;
    secure?: boolean;
    httponly?: boolean;
    samesite?: string;
    partitioned?: boolean;
    [attribute: string]: unknown;
}

export function parseSetCookieHeader(header: string): Map<string, SetCookieAttributes> {
    const cookies = new Map<string, SetCookieAttributes>();
    for (const line of splitSetCookieHeader(header)) {
        const [pair, ...attributes] = line.split(";").map((part) => part.trim());
        const [name, ...valueParts] = (pair || "").split("=");
        if (!name) continue;
        const parsed: SetCookieAttributes = {
            value: decodeIfEscaped(unquote(valueParts.join("=")))
        };
        for (const attribute of attributes) {
            const [rawName = "", ...rest] = attribute.split("=");
            const value = rest.join("=");
            const key = rawName.trim().toLowerCase();
            switch (key) {
                case "max-age":
                    parsed["max-age"] = value ? parseInt(value.trim(), 10) : undefined;
                    break;
                case "expires":
                    parsed.expires = value ? new Date(value.trim()) : undefined;
                    break;
                case "domain":
                    parsed.domain = value ? value.trim() : undefined;
                    break;
                case "path":
                    parsed.path = value ? value.trim() : undefined;
                    break;
                case "secure":
                    parsed.secure = true;
                    break;
                case "httponly":
                    parsed.httponly = true;
                    break;
                case "samesite":
                    parsed.samesite = value ? value.trim().toLowerCase() : undefined;
                    break;
                case "partitioned":
                    parsed.partitioned = true;
                    break;
                default:
                    parsed[key] = value ? value.trim() : true;
            }
        }
        cookies.set(name, parsed);
    }
    return cookies;
}

/** A parsed Set-Cookie line as the options it would be written again with. */
export function toCookieOptions(attributes: SetCookieAttributes): CookieOptions {
    return {
        maxAge: attributes["max-age"],
        expires: attributes.expires,
        domain: attributes.domain,
        path: attributes.path,
        secure: attributes.secure,
        httpOnly: attributes.httponly,
        sameSite: attributes.samesite as CookieOptions["sameSite"],
        partitioned: attributes.partitioned
    };
}

/** A Set-Cookie line for a value that is already encoded. */
function serializeEncoded(name: string, value: string, options: CookieOptions): string {
    const resolved = { ...options };
    const lower = name.toLowerCase();
    if (lower.startsWith("__host-")) {
        resolved.secure = true;
        resolved.path = "/";
        resolved.domain = undefined;
    } else if (lower.startsWith("__secure-")) resolved.secure = true;
    if (resolved.partitioned === true || resolved.sameSite?.toLowerCase() === "none")
        resolved.secure = true;

    let line = `${name}=${value}`;
    if (typeof resolved.maxAge === "number" && resolved.maxAge >= 0) {
        if (resolved.maxAge > MAX_COOKIE_SECONDS) {
            throw new Error(
                "Cookies Max-Age SHOULD NOT be greater than 400 days (34560000 seconds) in duration."
            );
        }
        line += `; Max-Age=${Math.floor(resolved.maxAge)}`;
    }
    if (resolved.domain) line += `; Domain=${resolved.domain}`;
    if (resolved.path) line += `; Path=${resolved.path}`;
    if (resolved.expires) {
        if (resolved.expires.getTime() - Date.now() > MAX_COOKIE_SECONDS * 1000) {
            throw new Error(
                "Cookies Expires SHOULD NOT be greater than 400 days (34560000 seconds) in the future."
            );
        }
        line += `; Expires=${resolved.expires.toUTCString()}`;
    }
    if (resolved.httpOnly) line += "; HttpOnly";
    if (resolved.secure) line += "; Secure";
    if (resolved.sameSite) {
        line += `; SameSite=${resolved.sameSite.charAt(0).toUpperCase()}${resolved.sameSite.slice(1)}`;
    }
    if (resolved.partitioned) line += "; Partitioned";
    return line;
}

export function serializeCookie(name: string, value: string, options: CookieOptions = {}): string {
    return serializeEncoded(name, encodeURIComponent(value), options);
}

/** `value.tag`, URI-encoded: the form a signed cookie travels in. */
export function signCookieValue(
    value: string,
    secret: string,
    scheme: MacScheme = COOKIE_MAC_SCHEMES[0] as MacScheme
): string {
    return encodeURIComponent(`${value}.${scheme.sign(value, secret)}`);
}

export function serializeSignedCookie(
    name: string,
    value: string,
    secret: string,
    options: CookieOptions = {},
    scheme: MacScheme = COOKIE_MAC_SCHEMES[0] as MacScheme
): string {
    return serializeEncoded(name, signCookieValue(value, secret, scheme), options);
}

/**
 * A signed cookie read back: `absent` when there is nothing that looks signed
 * (no cookie, no tag, or a tag no scheme writes), `invalid` when the tag does not
 * verify, `valid` with the value otherwise. `outdated` asks for it to be issued
 * again under the current scheme.
 */
export type SignedCookieRead =
    | { readonly status: "absent" }
    | { readonly status: "invalid" }
    | { readonly status: "valid"; readonly value: string; readonly outdated: boolean };

export function readSignedCookie(
    cookies: ReadonlyMap<string, string>,
    name: string,
    secret: string,
    schemes: readonly MacScheme[] = COOKIE_MAC_SCHEMES
): SignedCookieRead {
    const raw = cookies.get(name);
    if (!raw) return { status: "absent" };
    const dot = raw.lastIndexOf(".");
    if (dot < 1) return { status: "absent" };
    const value = raw.slice(0, dot);
    const tag = raw.slice(dot + 1);
    if (!schemes.some((scheme) => scheme.owns(tag))) return { status: "absent" };
    const check = verifyMac(schemes, value, tag, secret);
    return check.valid
        ? { status: "valid", value, outdated: check.outdated }
        : { status: "invalid" };
}

/** A cookie Polaris issues: its bare name and the attributes it is written with. */
export interface AuthCookie {
    readonly name: string;
    readonly attributes: CookieOptions;
}

/** `polaris.<stem>`, with the attributes every auth cookie has inside the boundary. */
export function authCookie(stem: string, overrides: CookieOptions = {}): AuthCookie {
    return {
        name: `${AUTH_COOKIE_PREFIX}.${stem}`,
        attributes: { secure: false, sameSite: "lax", path: "/", httpOnly: true, ...overrides }
    };
}

/**
 * The Set-Cookie lines one response carries, in order. Expiring a cookie first
 * drops any line already queued for it (or its `.N` chunks), so a value set and
 * ended in the same response never reaches the wire.
 */
export class SetCookieList {
    readonly lines: string[] = [];

    set(name: string, value: string, options: CookieOptions = {}): void {
        this.lines.push(serializeCookie(name, value, options));
    }

    setSigned(name: string, value: string, secret: string, options: CookieOptions = {}): void {
        this.lines.push(serializeSignedCookie(name, value, secret, options));
    }

    expire(cookie: AuthCookie): void {
        const exact = `${cookie.name}=`;
        const chunk = `${cookie.name}.`;
        const kept = this.lines.filter(
            (line) => !line.startsWith(exact) && !line.startsWith(chunk)
        );
        this.lines.splice(0, this.lines.length, ...kept);
        this.set(cookie.name, "", { ...cookie.attributes, maxAge: 0 });
    }
}
