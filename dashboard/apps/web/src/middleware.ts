/**
 * Hands the page being rendered its own path, as `x-polaris-path`.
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
import { cspNonce, strictCsp } from "@/lib/integrity/csp";
import { API_HOST_HEADER, apiCorsHeaders, isApiHostPath } from "@/lib/api-host";

const PATH_HEADER = "x-polaris-path";

export function middleware(request: NextRequest) {
    if (request.headers.get(API_HOST_HEADER) === "1") return apiHost(request);
    const headers = new Headers(request.headers);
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
