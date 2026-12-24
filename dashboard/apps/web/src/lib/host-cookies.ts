/**
 * Writing one of Polaris's own cookies from a server action or a route handler.
 *
 * Callers name the cookie by its stem (`polaris.session_token`,
 * `polaris_connection_state`) and these put it on the wire the way
 * `@polaris/core/host-cookies` says: `__Host-` over HTTPS, with the old names
 * expired, and never with a `Domain`. Screens and server actions read the stem
 * with nothing to do: the middleware translated their Cookie header already. An
 * API route is not behind the middleware, so it reads through `stemmedHeaders`.
 */

import { loadEnv } from "@polaris/config";
import { cookies, headers } from "next/headers";
import type { NextResponse } from "next/server";
import * as wire from "@polaris/core/host-cookies";

/** `POLARIS_SECURE_COOKIES`. Only a naming preference for plain HTTP: an
 *  environment that does not load (a test, a script) gets the bare names, and a
 *  running server has already refused to start on one. */
function secureFallback(): boolean {
    try {
        return loadEnv().POLARIS_SECURE_COOKIES;
    } catch {
        return false;
    }
}

/** Headers as both Next.js's read-only ones and a `Headers` can be read. */
type HeaderReader = { get(name: string): string | null } & Iterable<[string, string]>;

/** The transport of the request being answered. */
export function transportOf(request: {
    headers: HeaderReader;
    url?: string;
}): wire.CookieTransport {
    return wire.cookieTransport(request.headers, secureFallback(), request.url);
}

/** The headers with the Cookie header translated to stems, for an API route
 *  that reads a Polaris cookie or hands its headers to auth. A copy when there
 *  was anything to translate; the same headers, untouched, when there was not. */
export function stemmedHeaders<H extends HeaderReader>(source: H): H | Headers {
    const read = wire.readWireCookies(source.get("cookie"));
    if (!read.changed) return source;
    const copy = new Headers(Array.from(source));
    if (read.header) copy.set("cookie", read.header);
    else copy.delete("cookie");
    return copy;
}

/** Set (or, with an empty value and `maxAge: 0`, clear) a cookie from a server action. */
export async function setOwnedCookie(
    name: string,
    value: string,
    options: wire.WireCookieOptions
): Promise<void> {
    const transport = transportOf({ headers: await headers() });
    const store = await cookies();
    for (const cookie of wire.wireCookies({ name, value, options }, transport)) {
        store.set(cookie.name, cookie.value, cookie.options);
    }
}

/** Clear a cookie from a server action, under every name it can have. */
export async function clearOwnedCookie(name: string): Promise<void> {
    await setOwnedCookie(name, "", { path: "/", maxAge: 0, httpOnly: true, sameSite: "lax" });
}

/** The transport of a page at `origin`, for a flow that has already moved the
 *  browser onto it: what the browser sees, whatever the proxy reported. */
export function transportAt(origin: string): wire.CookieTransport {
    return { https: origin.startsWith("https:"), secureFallback: secureFallback() };
}

/** Set a cookie on a route handler's response. */
export function setOwnedResponseCookie(
    response: NextResponse,
    transport: wire.CookieTransport,
    name: string,
    value: string,
    options: wire.WireCookieOptions
): void {
    for (const cookie of wire.wireCookies({ name, value, options }, transport)) {
        response.cookies.set(cookie.name, cookie.value, cookie.options);
    }
}

/** Clear a cookie on a route handler's response, under every name it can have. */
export function clearOwnedResponseCookie(
    response: NextResponse,
    transport: wire.CookieTransport,
    name: string
): void {
    setOwnedResponseCookie(response, transport, name, "", {
        path: "/",
        maxAge: 0,
        httpOnly: true,
        sameSite: "lax"
    });
}

/** One Polaris cookie's value from a raw Cookie header, under any of its names. */
export function ownedCookieValue(
    header: string | null | undefined,
    stem: string
): string | undefined {
    const read = wire.readWireCookies(header);
    return read.header
        ?.split(";")
        .map((part) => part.trim())
        .find((part) => part.startsWith(`${stem}=`))
        ?.slice(stem.length + 1);
}
