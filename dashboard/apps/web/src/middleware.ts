/**
 * Hands every screen and server action its Polaris cookies under their stems,
 * and the page being rendered its own path, as `x-polaris-path`.
 *
 * Over HTTPS the browser holds `__Host-polaris.session_token` and the like
 * (`@polaris/core/host-cookies`); everything on the server reads the stem, so the
 * Cookie header is translated here, before any of it runs. A `__Host-` cookie
 * outranks the same stem under an old name, which is what keeps a cookie tossed
 * in from a sibling domain from shadowing the real one.
 *
 * The API is not matched, and must not be: a request through middleware has its
 * body cut at `middlewareClientMaxBodySize`, and uploads go through the API. Its
 * routes translate where they read: `getSession` in lib/session.ts, and
 * `stemmedHeaders` (lib/host-cookies.ts) where one hands its headers to auth.
 * better-auth's own route translates in `handle` (@polaris/auth), which also
 * moves cookies still held under an old name over.
 *
 * Next.js gives a server component no way to read the URL it is rendering, and
 * the session guard needs it to keep a PIN-locked app shut (see
 * `app-lock-service`): a layout persists across navigations inside it, so only
 * a per-request check, made from `requireUser`, sees every screen and every
 * server action (which post to the page they run on). A value the browser
 * sends under that name is overwritten, never trusted.
 *
 * It is also what keeps the developer API's own hostname to the API
 * (`lib/api-host.ts`): on a request the edge stamped as arriving there, only the
 * documented API answers, without a session cookie, and with CORS.
 */

import { NextResponse, type NextRequest } from "next/server";
import { readWireCookies } from "@polaris/core/host-cookies";
import { cspNonce, strictCsp } from "@/lib/integrity/csp";
import { API_HOST_HEADER, apiCorsHeaders, isApiHostPath } from "@/lib/api-host";
import enAuth from "../messages/en-US/auth.json";
import esAuth from "../messages/es-ES/auth.json";
import { decidePublicIp, refusedLanguage, IP_ACCESS_COOKIE, IP_ACCESS_MAX_AGE_S, PUBLIC_IP_HEADER, signIpAccess } from "@/lib/public-ip-access-token";

const PATH_HEADER = "x-polaris-path";

export function middleware(request: NextRequest) {
    if (request.headers.get(API_HOST_HEADER) === "1") return apiHost(request);
    // Stamped by the edge: this arrived on the server's bare public address (lib/public-ip-access-token).
    // Only that path is async, so every other request is answered as before.
    if (request.headers.get(PUBLIC_IP_HEADER) === "1") return publicIpGate(request);
    return pass(request);
}

async function publicIpGate(request: NextRequest): Promise<NextResponse> {
    const secret = process.env.POLARIS_AUTH_SECRET;
    const decision = await decidePublicIp({
        path: request.nextUrl.pathname,
        token: request.nextUrl.searchParams.get("token"),
        setupToken: process.env.POLARIS_SETUP_TOKEN,
        cookie: request.cookies.get(IP_ACCESS_COOKIE)?.value,
        secret
    });
    if (decision === "refuse") return publicIpRefused(request.headers.get("accept-language"));
    const response = pass(request);
    if (decision === "grant" && secret) {
        response.cookies.set(IP_ACCESS_COOKIE, await signIpAccess(secret), {
            httpOnly: true,
            // The edge only lets the public address through on https (:80 redirects).
            secure: true,
            sameSite: "lax",
            path: "/",
            maxAge: IP_ACCESS_MAX_AGE_S
        });
    }
    return response;
}

function pass(request: NextRequest): NextResponse {
    const headers = new Headers(request.headers);
    const read = readWireCookies(request.headers.get("cookie"));
    if (read.changed) {
        if (read.header) headers.set("cookie", read.header);
        else headers.delete("cookie");
    }
    headers.set(PATH_HEADER, request.nextUrl.pathname);
    // The strict script policy, report-only (lib/integrity/csp). On the request
    // too, which is where Next.js reads the nonce it puts on its own scripts.
    const policy = strictCsp(cspNonce());
    headers.set("content-security-policy-report-only", policy);
    const response = NextResponse.next({ request: { headers } });
    response.headers.set("Content-Security-Policy-Report-Only", policy);
    return response;
}

/**
 * The public address without the access cookie. Plain, with no app shell: the
 * whole point is that a scan of the address learns nothing about what is here.
 * The person who installed Polaris has the link that opens it.
 */
function publicIpRefused(acceptLanguage: string | null): NextResponse {
    // No account to read a language from: the browser's own first choice of the two shipped.
    const spanish = refusedLanguage(acceptLanguage) === "es";
    const words = (spanish ? esAuth : enAuth).publicIpRefused;
    const escape = (text: string) => text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
    const body =
        `<!DOCTYPE html><html lang="${spanish ? "es" : "en"}"><head><meta charset="utf-8"><meta name="robots" content="noindex"><meta name="viewport" content="width=device-width,initial-scale=1"><title>403</title></head>` +
        `<body style="font-family:system-ui,sans-serif;max-width:32rem;margin:4rem auto;padding:0 1rem;line-height:1.5;overflow-wrap:anywhere">` +
        `<h1 style="font-size:1.25rem">${escape(words.title)}</h1><p>${escape(words.body)}</p></body></html>`;
    return new NextResponse(body, {
        status: 403,
        headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", vary: "Accept-Language" }
    });
}

/**
 * A request on the API hostname. Anything outside the documented API is a JSON
 * 404, the screens included; a preflight is answered here; and the cookie header
 * is removed before the route runs, so a session can never be what authenticates
 * a call on this host - only the key in its Authorization header can.
 */
function apiHost(request: NextRequest): NextResponse {
    const cors = apiCorsHeaders(request.headers.get("access-control-request-headers"));
    if (!isApiHostPath(request.nextUrl.pathname)) {
        return NextResponse.json({ error: "Not found" }, { status: 404, headers: cors });
    }
    if (request.method === "OPTIONS") return new NextResponse(null, { status: 204, headers: cors });
    const headers = new Headers(request.headers);
    headers.delete("cookie");
    const response = NextResponse.next({ request: { headers } });
    for (const [name, value] of Object.entries(cors)) response.headers.set(name, value);
    return response;
}

export const config = {
    matcher: [
        // Everything but the API and the build's own files. A path with a dot in
        // it is still matched: an app's screen can end in a file name (Drive),
        // and one left unmatched would carry no path, and no lock.
        "/((?!api/|_next/).*)",
        // Everything at all on the API hostname, so nothing there - not the API
        // routes, not the build's files - is served without the check above.
        // `x-polaris-api-host` is API_HOST_HEADER; a matcher must be a literal.
        { source: "/:path*", has: [{ type: "header", key: "x-polaris-api-host", value: "1" }] }
    ]
};
