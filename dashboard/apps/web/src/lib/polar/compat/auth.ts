/**
 * Who is calling the compatible API. A Polaris API key with `polar.use`,
 * presented the way each client sends it: Claude Code puts
 * `ANTHROPIC_API_KEY` in `x-api-key` and `ANTHROPIC_AUTH_TOKEN` in
 * `Authorization: Bearer`; OpenAI clients always send Bearer. The owner must
 * also be allowed Polar right now: a key outlives a change of policy.
 *
 * A session on Polaris's native engine calls with its own session token
 * instead (`nativeSessionForToken`): it spends the models of the person who
 * started it, for as long as the session lasts, and no key enters its machine.
 *
 * The gateway adds two more (`lib/polar/gateway/profiles.ts`): a URL token in
 * the path (`/api/v1/t/<token>/...`, `/api/ollama/t/<token>/...`) for a client
 * that can only be given an address, and the Gemini wire's `x-goog-api-key`
 * header or `?key=`, read only on the routes that speak it. A key or token
 * bound to a client profile carries the profile, which every call is held to.
 */

import { authenticateApiKey } from "@/lib/api-key-auth";
import { nativeSessionForToken } from "@/lib/agents/session-service";
import { polarAccessFor, type PolarAccess } from "@/lib/polar/access";
import { compatError, errorResponse, isCompatError, type CompatError } from "@/lib/polar/compat/errors";
import { cacheHintOf, type CacheHint } from "@/lib/polar/gateway/cache";
import { profileForKey, verifyUrlToken, type GatewayProfile } from "@/lib/polar/gateway/profiles";

export interface CompatCaller {
    userId: string;
    /** The API key, or null for a native session's token. */
    keyId: string | null;
    /** The native session calling, or null for an API key. */
    sessionId: string | null;
    access: PolarAccess;
    /** The client profile the key or URL token is bound to; null or absent
     *  for none. */
    profile?: GatewayProfile | null;
    /** The URL token calling, or null/absent for any other credential. */
    urlTokenId?: string | null;
    /** What the request said about the response cache (`X-Polar-Cache`). */
    cache?: CacheHint;
}

/** Where a credential may also be presented, beside the headers every route reads. */
export interface CallerOptions {
    /** The Gemini wire: `x-goog-api-key`, or `?key=` in the address. */
    gemini?: boolean;
}

/** The URL token in a gateway path, or null. Pure. */
export function urlTokenOf(url: string): string | null {
    let path: string;
    try {
        path = new URL(url).pathname;
    } catch {
        return null;
    }
    const found = /^\/api\/(?:v1|ollama)\/t\/([^/]+)(?:\/|$)/.exec(path);
    if (!found) return null;
    try {
        return decodeURIComponent(found[1]!);
    } catch {
        return null;
    }
}

/** The request with a Gemini credential moved into the Bearer header. */
function withGeminiKey(request: Request): Request {
    if (request.headers.get("authorization") || request.headers.get("x-api-key")) return request;
    const key =
        request.headers.get("x-goog-api-key")?.trim() ||
        (() => {
            try {
                return new URL(request.url).searchParams.get("key")?.trim() ?? "";
            } catch {
                return "";
            }
        })();
    if (!key) return request;
    const headers = new Headers(request.headers);
    headers.set("authorization", `Bearer ${key}`);
    return new Request(request.url, { method: "GET", headers });
}

/** The request as `authenticateApiKey` reads it: an `x-api-key` stands in for
 *  a missing Bearer header. Only headers are read, so no body is copied. */
function withBearer(request: Request): Request {
    if (request.headers.get("authorization")) return request;
    const key = request.headers.get("x-api-key")?.trim();
    if (!key) return request;
    const headers = new Headers(request.headers);
    headers.set("authorization", `Bearer ${key}`);
    return new Request(request.url, { method: "GET", headers });
}

/** The Bearer value, or "" when there is none. */
function bearerOf(request: Request): string {
    const header = request.headers.get("authorization") ?? "";
    return /^Bearer\s+/i.test(header) ? header.replace(/^Bearer\s+/i, "").trim() : "";
}

export async function compatCaller(
    request: Request,
    options: CallerOptions = {}
): Promise<CompatCaller | CompatError> {
    const cache = cacheHintOf(request.headers);
    const token = urlTokenOf(request.url);
    if (token !== null) {
        const verified = await verifyUrlToken(token).catch((error: unknown) => {
            console.error("polar gateway: URL token lookup failed", error instanceof Error ? error.message : error);
            return null;
        });
        if (!verified) return compatError("authentication_error", "Invalid or revoked Polar URL token.");
        const access = await polarAccessFor(verified.userId);
        if (!access.use) return compatError("permission_error", "This account is not allowed to use Polar.");
        return {
            userId: verified.userId,
            keyId: null,
            sessionId: null,
            access,
            profile: verified.profile,
            urlTokenId: verified.id,
            cache
        };
    }
    const authorized = withBearer(options.gemini ? withGeminiKey(request) : request);
    const principal = await authenticateApiKey(authorized);
    if (!principal) {
        const session = await nativeSessionForToken(bearerOf(authorized)).catch((error: unknown) => {
            console.error("[polar] native session token lookup failed", error);
            return null;
        });
        if (!session) return compatError("authentication_error", "Invalid or missing Polaris API key.");
        const access = await polarAccessFor(session.userId);
        if (!access.use) {
            return compatError("permission_error", "This account is not allowed to use Polar.");
        }
        return { userId: session.userId, keyId: null, sessionId: session.id, access, profile: null, urlTokenId: null, cache };
    }
    if (!principal.scopes.includes("polar.use")) {
        return compatError("permission_error", "This API key does not have the polar.use permission.");
    }
    const [access, profile] = await Promise.all([
        polarAccessFor(principal.userId),
        // A binding that cannot be read must not let the key through without
        // its profile's rules: the call fails instead.
        profileForKey(principal.keyId).catch((error: unknown) => {
            console.error("polar gateway: key binding lookup failed", error instanceof Error ? error.message : error);
            return undefined;
        })
    ]);
    if (!access.use) {
        return compatError("permission_error", "This account is not allowed to use Polar.");
    }
    if (profile === undefined) return compatError("api_error", "Polar could not read this key's settings. Try again.");
    return { userId: principal.userId, keyId: principal.keyId, sessionId: null, access, profile, urlTokenId: null, cache };
}

/**
 * The HEAD and OPTIONS answer free-claude-code gives on each generation route
 * (`api/routes.py`, `_probe_response`): 204 with the methods allowed, behind
 * the same key check as the route, so a client can test its key and base URL
 * without spending a call.
 */
export function compatProbe(allow: string, wire: "anthropic" | "openai") {
    return async (request: Request): Promise<Response> => {
        const caller = await compatCaller(request);
        if (isCompatError(caller)) return errorResponse(caller, wire);
        return new Response(null, { status: 204, headers: { allow } });
    };
}
