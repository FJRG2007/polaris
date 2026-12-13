/**
 * What Polaris's own cookies are called on the wire.
 *
 * Over HTTPS every sign-in, session and state cookie Polaris sets carries the
 * `__Host-` prefix: the browser then only accepts it from this exact host, with
 * `Secure`, `Path=/` and no `Domain`. Without it, a neighbor under the same
 * parent domain (`a.example.com` next to `b.example.com`, before that parent is
 * on the Public Suffix List) can set `polaris.session_token` with
 * `Domain=example.com` and have it sent here, shadowing the real session or
 * planting one of its own (cookie tossing, CWE-784). Over plain HTTP - a LAN
 * address, where `__Host-` cannot exist - the names stay what they always were.
 *
 * The server never sees the prefix. Everything behind the boundary keeps reading
 * and writing the stem (`polaris.session_token`): the incoming Cookie header is
 * translated by `readWireCookies`, outgoing cookies by `wireCookies` and
 * `wireSetCookie`. That is what lets an installed deployment take this change
 * without signing anybody out:
 *
 * - **Read**: a `__Host-` cookie wins over the same stem under any other name (a
 *   tossed cookie cannot be `__Host-`, so it can never outrank the real one). An
 *   old name alone is still accepted.
 * - **Reissue**: the identity cookies a browser still holds under an old name
 *   are written again under the new one (`migrationSetCookies`), and every write
 *   over HTTPS also expires the old names.
 *
 * The technique is the one the cookie prefixes spec was written for (RFC 6265bis
 * section 4.1.3), applied at the edge of the app rather than inside the auth
 * library, which has no per-request notion of the transport. Pure, so it runs in
 * the Next.js middleware (edge runtime) as well as on the server.
 */

/** better-auth's `cookiePrefix`, and the namespace every Polaris cookie lives in. */
export const AUTH_COOKIE_PREFIX = "polaris";

export const HOST_PREFIX = "__Host-";
export const SECURE_PREFIX = "__Secure-";

/** How long a session and a remembered device last: `SESSION_MAX_AGE` in
 *  @polaris/auth and better-auth's own `trustDeviceMaxAge`, both thirty days. */
const REMEMBERED_SECONDS = 60 * 60 * 24 * 30;

/** The browser's mark (apps/web `lib/device-sessions/browser-mark`). */
export const BROWSER_MARK_COOKIE = "polaris.browser_mark";
/** The session token's rotating half (apps/web `lib/session-risk/cookies`). */
export const ROTOR_COOKIE = "polaris.session_rotor";
/** The Device Bound Session Credentials cookie (apps/web `lib/session-risk/cookies`). */
export const DBSC_COOKIE = "polaris.dbsc";

/**
 * Stems the server believes only under a name this host alone can have set on
 * the transport (`heldOwnCookie` in the web app): over HTTPS, `__Host-` and
 * nothing else. The middleware hands these on exactly as the browser sent them,
 * never under the stem: a stemmed copy has lost its prefix, so it reads as a
 * cookie anybody could have planted, and the cookie as missing.
 */
export const HELD_AS_SENT: ReadonlySet<string> = new Set([
    BROWSER_MARK_COOKIE,
    ROTOR_COOKIE,
    DBSC_COOKIE
]);

/** The cookies Polaris writes that are not under its prefix. */
const UNPREFIXED_OWNED: ReadonlySet<string> = new Set(["gh_manifest_state"]);

/** How the request a cookie answers arrived. */
export interface CookieTransport {
    /** The browser is on HTTPS, as the proxy in front reports it. */
    readonly https: boolean;
    /** `POLARIS_SECURE_COOKIES`: a deployment that asked for `__Secure-` names
     *  keeps them where the transport cannot be told apart from plain HTTP. */
    readonly secureFallback: boolean;
}

/** The attributes a cookie is written with: the shape Next.js and better-auth share. */
export interface WireCookieOptions {
    maxAge?: number;
    expires?: Date;
    domain?: string;
    path?: string;
    secure?: boolean;
    httpOnly?: boolean;
    sameSite?: "lax" | "strict" | "none";
    partitioned?: boolean;
}

export interface WireCookie<O extends WireCookieOptions = WireCookieOptions> {
    readonly name: string;
    readonly value: string;
    readonly options: O;
}

/** What a request's Cookie header says, translated for the code behind the boundary. */
export interface WireRead {
    /** The header with every Polaris cookie under its stem, or null for none. */
    readonly header: string | null;
    /** Whether `header` differs from what the browser sent. */
    readonly changed: boolean;
    /** Every Polaris stem the browser sent, under any name. */
    readonly present: ReadonlySet<string>;
    /** Stems the browser only holds under an old name, with the raw value. */
    readonly legacy: ReadonlyMap<string, string>;
}

/** The name without its `__Host-`/`__Secure-` prefix. Browsers match the
 *  prefixes without regard to case, so this does too. */
export function cookieStem(name: string): string {
    const lower = name.toLowerCase();
    if (lower.startsWith(HOST_PREFIX.toLowerCase())) return name.slice(HOST_PREFIX.length);
    if (lower.startsWith(SECURE_PREFIX.toLowerCase())) return name.slice(SECURE_PREFIX.length);
    return name;
}

/** Whether a stem is one of Polaris's own cookies. */
export function ownedCookie(stem: string): boolean {
    return (
        stem.startsWith(`${AUTH_COOKIE_PREFIX}.`) ||
        stem.startsWith(`${AUTH_COOKIE_PREFIX}_`) ||
        UNPREFIXED_OWNED.has(stem)
    );
}

/** The transport a request came over: `X-Forwarded-Proto` from the proxy in
 *  front (Traefik sets it and replaces whatever the client sent), else the URL. */
export function cookieTransport(
    headers: { get(name: string): string | null },
    secureFallback: boolean,
    url?: string
): CookieTransport {
    const forwarded = headers.get("x-forwarded-proto")?.split(",")[0]?.trim().toLowerCase();
    const https = forwarded ? forwarded === "https" : (url?.startsWith("https:") ?? false);
    return { https, secureFallback };
}

/** The name a stem goes out under on this transport. */
export function wireCookieName(stem: string, transport: CookieTransport): string {
    if (!ownedCookie(stem)) return stem;
    if (transport.https) return `${HOST_PREFIX}${stem}`;
    if (transport.secureFallback) return `${SECURE_PREFIX}${stem}`;
    return stem;
}

function rank(name: string): number {
    const lower = name.toLowerCase();
    if (lower.startsWith(HOST_PREFIX.toLowerCase())) return 3;
    if (lower.startsWith(SECURE_PREFIX.toLowerCase())) return 2;
    return 1;
}

/**
 * Translate a Cookie header for the code behind the boundary: each Polaris cookie
 * once, under its stem, with the value of its strongest name (`__Host-`, then
 * `__Secure-`, then the bare one; the first of equals). Everything else passes
 * through untouched and in order. Values are kept exactly as sent.
 */
export function readWireCookies(header: string | null | undefined): WireRead {
    const parts = (header ?? "")
        .split(";")
        .map((part) => part.trim())
        .filter((part) => part !== "");
    const best = new Map<string, { rank: number; value: string }>();
    for (const part of parts) {
        const eq = part.indexOf("=");
        if (eq <= 0) continue;
        const name = part.slice(0, eq).trim();
        const stem = cookieStem(name);
        if (!ownedCookie(stem)) continue;
        const held = best.get(stem);
        const strength = rank(name);
        if (!held || strength > held.rank)
            best.set(stem, { rank: strength, value: part.slice(eq + 1) });
    }

    const out: string[] = [];
    const written = new Set<string>();
    for (const part of parts) {
        const eq = part.indexOf("=");
        const name = eq <= 0 ? "" : part.slice(0, eq).trim();
        const stem = cookieStem(name);
        const chosen = name ? best.get(stem) : undefined;
        if (!chosen) {
            out.push(part);
            continue;
        }
        if (written.has(stem)) continue;
        written.add(stem);
        out.push(`${stem}=${chosen.value}`);
    }

    const legacy = new Map<string, string>();
    for (const [stem, held] of best) if (held.rank < 3) legacy.set(stem, held.value);
    const translated = out.length > 0 ? out.join("; ") : null;
    const original = parts.length > 0 ? parts.join("; ") : null;
    return {
        header: translated,
        changed: translated !== original,
        present: new Set(best.keys()),
        legacy
    };
}

function expired(name: string, secure: boolean): WireCookie {
    return {
        name,
        value: "",
        options: {
            path: "/",
            maxAge: 0,
            httpOnly: true,
            sameSite: "lax",
            ...(secure ? { secure: true } : {})
        }
    };
}

/**
 * The cookies to write for one a caller set under its stem. Never with a
 * `Domain`: a Polaris cookie belongs to the host that set it and no other. Over
 * HTTPS it is the `__Host-` cookie plus the expiry of both old names, so a
 * browser that still held one stops sending it.
 */
export function wireCookies<O extends WireCookieOptions>(
    cookie: WireCookie<O>,
    transport: CookieTransport
): WireCookie[] {
    const stem = cookieStem(cookie.name);
    if (!ownedCookie(stem)) return [cookie];
    const { domain: _domain, ...options } = cookie.options;
    if (transport.https) {
        return [
            expired(stem, false),
            expired(`${SECURE_PREFIX}${stem}`, true),
            {
                name: `${HOST_PREFIX}${stem}`,
                value: cookie.value,
                options: { ...options, secure: true, path: "/" }
            }
        ];
    }
    if (transport.secureFallback) {
        return [
            {
                name: `${SECURE_PREFIX}${stem}`,
                value: cookie.value,
                options: { ...options, secure: true }
            }
        ];
    }
    return [{ name: stem, value: cookie.value, options }];
}

/** One cookie as a Set-Cookie line, its value written exactly as given. */
export function serializeWireCookie(cookie: WireCookie): string {
    const { options } = cookie;
    const parts = [`${cookie.name}=${cookie.value}`];
    if (options.maxAge !== undefined) parts.push(`Max-Age=${Math.floor(options.maxAge)}`);
    if (options.expires) parts.push(`Expires=${options.expires.toUTCString()}`);
    if (options.domain) parts.push(`Domain=${options.domain}`);
    parts.push(`Path=${options.path ?? "/"}`);
    if (options.httpOnly) parts.push("HttpOnly");
    if (options.secure) parts.push("Secure");
    if (options.sameSite)
        parts.push(`SameSite=${options.sameSite[0]!.toUpperCase()}${options.sameSite.slice(1)}`);
    if (options.partitioned) parts.push("Partitioned");
    return parts.join("; ");
}

/**
 * The same rule for a Set-Cookie line as a library wrote it: renamed for the
 * transport, `Domain` dropped, and over HTTPS `Path=/` and `Secure` forced and
 * the old names expired. A line for somebody else's cookie is left alone.
 */
export function wireSetCookie(line: string, transport: CookieTransport): string[] {
    const [pair = "", ...attributes] = line.split(";");
    const eq = pair.indexOf("=");
    if (eq <= 0) return [line];
    const stem = cookieStem(pair.slice(0, eq).trim());
    if (!ownedCookie(stem)) return [line];
    const value = pair.slice(eq + 1).trim();
    const kept = attributes
        .map((attribute) => attribute.trim())
        .filter((attribute) => attribute !== "")
        .filter((attribute) => {
            const key = attribute.split("=")[0]!.trim().toLowerCase();
            if (key === "domain") return false;
            return !transport.https || (key !== "path" && key !== "secure");
        });
    if (transport.https) {
        return [
            serializeWireCookie(expired(stem, false)),
            serializeWireCookie(expired(`${SECURE_PREFIX}${stem}`, true)),
            [`${HOST_PREFIX}${stem}=${value}`, ...kept, "Path=/", "Secure"].join("; ")
        ];
    }
    if (transport.secureFallback) {
        const secure = kept.some((attribute) => attribute.toLowerCase() === "secure");
        return [
            [`${SECURE_PREFIX}${stem}=${value}`, ...kept, ...(secure ? [] : ["Secure"])].join("; ")
        ];
    }
    return [[`${stem}=${value}`, ...kept].join("; ")];
}

/** The stem a Set-Cookie line writes, when it is a Polaris cookie. */
export function setCookieStem(line: string): string | null {
    const pair = line.split(";")[0] ?? "";
    const eq = pair.indexOf("=");
    if (eq <= 0) return null;
    const stem = cookieStem(pair.slice(0, eq).trim());
    return ownedCookie(stem) ? stem : null;
}

const SESSION_STEM = `${AUTH_COOKIE_PREFIX}.session_token`;
const DONT_REMEMBER_STEM = `${AUTH_COOKIE_PREFIX}.dont_remember`;
const TRUST_DEVICE_STEM = `${AUTH_COOKIE_PREFIX}.trust_device`;

/** How long a carried-over identity cookie may live in the browser, or null for
 *  "until it closes"; undefined for a cookie that is not carried over. The
 *  server's own record still decides whether it is any good: this only matches
 *  what better-auth would have written. */
function carriedLifetime(stem: string, present: ReadonlySet<string>): number | null | undefined {
    if (stem === DONT_REMEMBER_STEM) return null;
    if (stem === TRUST_DEVICE_STEM) return REMEMBERED_SECONDS;
    if (stem === SESSION_STEM || stem.startsWith(`${SESSION_STEM}_multi-`)) {
        return present.has(DONT_REMEMBER_STEM) ? null : REMEMBERED_SECONDS;
    }
    return undefined;
}

/**
 * The Set-Cookie lines that move a browser's identity cookies from an old name
 * to `__Host-`, over HTTPS only: the session, the other accounts it holds, the
 * "don't remember me" mark and a remembered device. The short-lived ones (a
 * challenge, a cache, an OAuth state) are read under the old name until they
 * end on their own. A stem the response already writes is left to it.
 */
export function migrationSetCookies(
    read: WireRead,
    transport: CookieTransport,
    written: ReadonlySet<string> = new Set()
): string[] {
    if (!transport.https) return [];
    const lines: string[] = [];
    for (const [stem, value] of read.legacy) {
        if (written.has(stem)) continue;
        const lifetime = carriedLifetime(stem, read.present);
        if (lifetime === undefined) continue;
        const options: WireCookieOptions = { httpOnly: true, sameSite: "lax", path: "/" };
        if (lifetime !== null) options.maxAge = lifetime;
        for (const cookie of wireCookies({ name: stem, value, options }, transport)) {
            lines.push(serializeWireCookie(cookie));
        }
    }
    return lines;
}
