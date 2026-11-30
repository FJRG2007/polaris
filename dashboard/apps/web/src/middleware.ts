/**
 * Hands the page being rendered its own path, as `x-polaris-path`.
 *
 * Next.js gives a server component no way to read the URL it is rendering, and
 * the session guard needs it to keep a PIN-locked app shut (see
 * `app-lock-service`): a layout persists across navigations inside it, so only
 * a per-request check, made from `requireUser`, sees every screen and every
 * server action (which post to the page they run on). A value the browser
 * sends under that name is overwritten, never trusted.
 */

import { NextResponse, type NextRequest } from "next/server";
import * as csp from "@/lib/integrity/csp";

const PATH_HEADER = "x-polaris-path";

export function middleware(request: NextRequest) {
    const headers = new Headers(request.headers);
    headers.set(PATH_HEADER, request.nextUrl.pathname);
    // The strict script policy, report-only (lib/integrity/csp). On the request
    // too, which is where Next.js reads the nonce it puts on its own scripts, and
    // as `x-nonce` for the root layout's own inline scripts.
    const nonce = csp.cspNonce();
    headers.set("content-security-policy-report-only", csp.strictCsp(nonce));
    headers.set(csp.NONCE_HEADER, nonce);
    const response = NextResponse.next({ request: { headers } });
    for (const [name, value] of csp.pagePolicyHeaders(nonce, request.nextUrl.origin)) response.headers.set(name, value);
    return response;
}

export const config = {
    // Everything but the API and the build's own files. A path with a dot in
    // it is still matched: an app's screen can end in a file name (Drive),
    // and one left unmatched would carry no path, and no lock.
    matcher: ["/((?!api/|_next/).*)"]
};
