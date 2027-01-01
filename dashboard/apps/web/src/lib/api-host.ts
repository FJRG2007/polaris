/**
 * What the developer API's own hostname serves, and how a request on it is told
 * apart from one on the dashboard.
 *
 * The owner can give the public API a hostname of its own (`api.example.com`), set
 * in Domains. The edge routes that name to the dashboard like any other, but stamps
 * every request on it with `x-polaris-api-host` (`api-host-edge.ts`), overwriting
 * whatever a client sent under that name. The middleware reads the stamp and, on
 * that host only, answers nothing but the documented API: the screens and the
 * dashboard's internal `/api/*` routes are a 404 there, a session cookie is dropped
 * before any route sees it, so only an API key (or an alert address's secret)
 * authenticates, and CORS is open, since no request on it carries credentials a
 * browser would attach on its own.
 *
 * A client that sends the header to the dashboard's own hostname only narrows what
 * it can reach, so trusting it from the edge needs no further proof.
 *
 * Every app is also called at `<app>/v1/...` there (`api-addresses.ts`).
 *
 * Pure: the middleware runs on the edge runtime, where the
 * route list (`api-docs/routes.ts`, with its schemas) cannot be imported. A test
 * holds these prefixes to that list, so a documented route cannot be left off.
 */

import { API_APPS, aliasedRoute } from "./api-addresses";
import { GATEWAY_EXPOSED_HEADERS } from "./polar/gateway/answer-headers";

/** The request header the edge sets on every request to the API hostname. */
export const API_HOST_HEADER = "x-polaris-api-host";

/**
 * The paths the API hostname answers. A trailing slash is a prefix; anything else
 * is that path exactly or a path under it.
 */
export const API_HOST_PATHS = [
    "/api/v1/",
    "/api/v1beta/",
    "/api/mcp",
    "/api/ollama",
    "/api/alerts/",
    "/api/cli/session",
    "/api/openapi.json"
] as const;

/** Whether `pathname` is part of the public API the API hostname serves. */
export function isApiHostPath(pathname: string): boolean {
    if (aliasedRoute(pathname) !== null) return true;
    for (const path of API_HOST_PATHS) {
        if (path.endsWith("/")) {
            if (pathname.startsWith(path)) return true;
        } else if (pathname === path || pathname.startsWith(`${path}/`)) {
            return true;
        }
    }
    return false;
}

/** What the API hostname answers at its root: where each app's API starts, and
 *  the document that describes them all. */
export function apiHostIndex() {
    return {
        name: "Polaris API",
        apps: Object.fromEntries(API_APPS.map((app) => [app, `/${app}/v1`])),
        reference: "/api/openapi.json"
    };
}

/** Headers a script on another origin may read from an answer. */
const EXPOSED = [
    "Retry-After",
    "X-RateLimit-Limit",
    "X-RateLimit-Remaining",
    "X-RateLimit-Reset",
    ...GATEWAY_EXPOSED_HEADERS
];

/**
 * CORS for the API hostname. Any origin, and never credentials: a key is sent in
 * the Authorization header by code that holds it, so there is no ambient cookie a
 * foreign page could ride on, and a wildcard is what a public API answers with.
 * `requestedHeaders` is the preflight's `Access-Control-Request-Headers`, echoed so
 * an endpoint's own headers (`X-Dedup-Key`, `Title`) pass without a list to keep.
 */
export function apiCorsHeaders(requestedHeaders?: string | null): Record<string, string> {
    return {
        "access-control-allow-origin": "*",
        "access-control-allow-methods": "GET, POST, PUT, PATCH, DELETE, OPTIONS",
        "access-control-allow-headers": requestedHeaders?.trim() || "Authorization, Content-Type, Accept",
        "access-control-expose-headers": EXPOSED.join(", "),
        "access-control-max-age": "600"
    };
}
