/**
 * better-auth's requests and answers at the boundary of the app: the Cookie
 * header translated to stems on the way in, and every Polaris cookie renamed for
 * the transport on the way out (`@polaris/core/host-cookies`). `handle` in
 * auth.ts is the caller; kept apart so it can be driven without a database.
 */

import * as hostCookies from "@polaris/core/host-cookies";

/** Translate a request the way `handle` does and serve it with `serve`. */
export async function serveOnTheWire(
    incoming: Request,
    secureFallback: boolean,
    serve: (request: Request) => Promise<Response>
): Promise<Response> {
    const transport = hostCookies.cookieTransport(incoming.headers, secureFallback, incoming.url);
    const read = hostCookies.readWireCookies(incoming.headers.get("cookie"));
    const request = read.changed ? withCookieHeader(incoming, read.header) : incoming;
    return onTheWire(await serve(request), read, transport);
}

/** The request with its Cookie header replaced; the body goes along unread. */
export function withCookieHeader(request: Request, cookie: string | null): Request {
    const headers = new Headers(request.headers);
    if (cookie) headers.set("cookie", cookie);
    else headers.delete("cookie");
    return new Request(request, { headers });
}

/**
 * better-auth's answer as the browser gets it: every Polaris cookie it sets
 * renamed for the transport (`__Host-` over HTTPS), and the identity cookies the
 * browser still held under an old name written again under the new one.
 */
export function onTheWire(
    response: Response,
    read: hostCookies.WireRead,
    transport: hostCookies.CookieTransport
): Response {
    const lines = response.headers.getSetCookie();
    const written = new Set(lines.map(hostCookies.setCookieStem).filter((stem) => stem !== null));
    const carried = hostCookies.migrationSetCookies(read, transport, written);
    if (lines.length === 0 && carried.length === 0) return response;
    const headers = new Headers(response.headers);
    headers.delete("set-cookie");
    for (const line of lines) {
        for (const wire of hostCookies.wireSetCookie(line, transport))
            headers.append("set-cookie", wire);
    }
    for (const line of carried) headers.append("set-cookie", line);
    return new Response(response.body, {
        status: response.status,
        statusText: response.statusText,
        headers
    });
}
