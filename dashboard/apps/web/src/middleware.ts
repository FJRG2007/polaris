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
 */

import { NextResponse, type NextRequest } from "next/server";
import { readWireCookies } from "@polaris/core/host-cookies";
import { cspNonce, strictCsp } from "@/lib/integrity/csp";

const PATH_HEADER = "x-polaris-path";

export function middleware(request: NextRequest) {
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

export const config = {
    // Everything but the API (see above) and the build's own files. A path
    // with a dot in it is still matched: an app's screen can end in a file name
    // (Drive), and one left unmatched would carry no path, and no lock.
    matcher: ["/((?!api/|_next/).*)"]
};
