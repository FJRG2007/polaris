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
 *
 * A repository run on a model only this instance can reach calls with its own
 * key (`rn.`, `lib/agents/run-model-key.ts`): good for chat completions alone,
 * for the one model the run was dispatched on, while that run is going.
 *
 * A key or token made on an organization's shelf acts for that organization
 * (`orgId`, and the scope chain in `scope`), and is refused once the person
 * who made it is no longer on its roster. Everything else acts for the person
 * alone, which is every credential made before organizations had a Polar scope.
 */

import { authenticateApiKey } from "@/lib/api-key-auth";
import { nativeSessionForToken } from "@/lib/agents/session-service";

/** A native session's token, or the key of a review pass on the native engine. */
async function nativeOrReviewSession(token: string): Promise<{ id: string; userId: string } | null> {
    const session = await nativeSessionForToken(token);
    if (session || !token.startsWith("rv.")) return session;
    const { reviewForToken } = await import("@/lib/agents/session-reviewer-service");
    return reviewForToken(token);
}
import { polarAccessFor, type PolarAccess } from "@/lib/polar/access";
import {
    compatError,
    errorResponse,
    isCompatError,
    type CompatError
} from "@/lib/polar/compat/errors";
import { cacheHintOf, type CacheHint } from "@/lib/polar/gateway/cache";
import { scopesFor, type PolarScope } from "@/lib/polar/scope";
import {
    bindingForKey,
    stillOnRoster,
    verifyUrlToken,
    type GatewayProfile
} from "@/lib/polar/gateway/profiles";

export interface CompatCaller {
    userId: string;
    /** The API key, or null for a native session's token. */
    keyId: string | null;
    /** The native session calling, or null for an API key. */
    sessionId: string | null;
    /** The repository run calling with its run key, or null/absent for any other. */
    runId?: string | null;
    access: PolarAccess;
    /** The client profile the key or URL token is bound to; null or absent
     *  for none. */
    profile?: GatewayProfile | null;
    /** The URL token calling, or null/absent for any other credential. */
    urlTokenId?: string | null;
    /** What the request said about the response cache (`X-Polar-Cache`). */
    cache?: CacheHint;
    /** The organization the credential acts for, confirmed on its roster;
     *  null or absent for the person's own. */
    orgId?: string | null;
    /** The request's own tags, for its usage row (`gateway/tags.ts`). */
    tags?: string[];
    /** The scopes this call is under, widest first (`scopesFor`). */
    scope?: PolarScope[];
}

const LEFT_ORG = "This credential was made for an organization this account is no longer part of.";

/** Whether a credential made for an organization may still act for it: its
 *  maker must be on the roster. A roster that cannot be read refuses. */
export async function orgStillHeld(userId: string, orgId: string | null): Promise<boolean> {
    if (!orgId) return true;
    return stillOnRoster(userId, orgId).catch((error: unknown) => {
        console.error(
            "polar gateway: roster lookup failed",
            error instanceof Error ? error.message : error
        );
        return false;
    });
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
    const found = /^(?:\/api\/(?:v1|ollama)|(?:\/api)?\/polar\/(?:v1|ollama))\/t\/([^/]+)(?:\/|$)/.exec(path);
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

/** The one route a run key opens. */
const RUN_KEY_PATH = /\/chat\/completions\/?$/;

/**
 * The caller a repository run's key stands for: the repository owner's account,
 * with the run's model pinned the way a client profile pins one, so a call that
 * names anything else still runs on the model the run was given.
 */
async function runCaller(token: string, request: Request, cache: CacheHint): Promise<CompatCaller | CompatError> {
    const refused = compatError("authentication_error", "Invalid or missing Polaris API key.");
    if (request.method !== "POST" || !RUN_KEY_PATH.test(new URL(request.url).pathname)) return refused;
    const { runForModelToken } = await import("@/lib/agents/run-model-key");
    const holder = await runForModelToken(token).catch((error: unknown) => {
        console.error("[polar] run key lookup failed", error instanceof Error ? error.message : error);
        return null;
    });
    if (!holder) return refused;
    const access = await polarAccessFor(holder.userId);
    if (!access.use) return compatError("permission_error", "This account is not allowed to use Polar.");
    return {
        userId: holder.userId,
        keyId: null,
        sessionId: null,
        runId: holder.runId,
        access: { ...access, actingOrg: null },
        profile: {
            id: `run:${holder.runId}`,
            name: "Repository run",
            systemPrompt: "",
            model: holder.model,
            monthlyTokens: null,
            monthlyRequests: null,
            monthlyUsd: null
        },
        urlTokenId: null,
        cache,
        orgId: null,
        scope: scopesFor(holder.userId, null)
    };
}

/**
 * A Code session started on a model group: its key calls the chat endpoints,
 * on that group and nothing else, while the session is live.
 */
async function groupSessionCaller(
    token: string,
    request: Request,
    cache: CacheHint
): Promise<CompatCaller | CompatError> {
    const refused = compatError("authentication_error", "Invalid or missing Polaris API key.");
    if (request.method !== "POST" || !RUN_KEY_PATH.test(new URL(request.url).pathname)) return refused;
    const { sessionForGroupToken } = await import("@/lib/agents/session-group-key");
    const holder = await sessionForGroupToken(token).catch((error: unknown) => {
        console.error("[polar] group session key lookup failed", error instanceof Error ? error.message : error);
        return null;
    });
    if (!holder) return refused;
    const access = await polarAccessFor(holder.userId);
    if (!access.use) return compatError("permission_error", "This account is not allowed to use Polar.");
    return {
        userId: holder.userId,
        keyId: null,
        sessionId: holder.sessionId,
        access: { ...access, actingOrg: null },
        profile: {
            id: `session:${holder.sessionId}`,
            name: "Code session",
            systemPrompt: "",
            model: holder.model,
            monthlyTokens: null,
            monthlyRequests: null,
            monthlyUsd: null
        },
        urlTokenId: null,
        cache,
        orgId: null,
        scope: scopesFor(holder.userId, null)
    };
}

export async function compatCaller(
    request: Request,
    options: CallerOptions = {}
): Promise<CompatCaller | CompatError> {
    const cache = cacheHintOf(request.headers);
    const token = urlTokenOf(request.url);
    if (token !== null) {
        const verified = await verifyUrlToken(token).catch((error: unknown) => {
            console.error(
                "polar gateway: URL token lookup failed",
                error instanceof Error ? error.message : error
            );
            return null;
        });
        if (!verified)
            return compatError("authentication_error", "Invalid or revoked Polar URL token.");
        const [access, held] = await Promise.all([
            polarAccessFor(verified.userId),
            orgStillHeld(verified.userId, verified.orgId)
        ]);
        if (!access.use)
            return compatError("permission_error", "This account is not allowed to use Polar.");
        if (!held) return compatError("permission_error", LEFT_ORG);
        return {
            userId: verified.userId,
            keyId: null,
            sessionId: null,
            access: { ...access, actingOrg: verified.orgId },
            profile: verified.profile,
            urlTokenId: verified.id,
            cache,
            orgId: verified.orgId,
            scope: scopesFor(verified.userId, verified.orgId)
        };
    }
    const authorized = withBearer(options.gemini ? withGeminiKey(request) : request);
    const principal = await authenticateApiKey(authorized);
    if (!principal) {
        const bearer = bearerOf(authorized);
        if (bearer.startsWith("rn.")) return runCaller(bearer, request, cache);
        if (bearer.startsWith("sg.")) return groupSessionCaller(bearer, request, cache);
        const session = await nativeOrReviewSession(bearer).catch(
            (error: unknown) => {
                console.error("[polar] native session token lookup failed", error);
                return null;
            }
        );
        if (!session)
            return compatError("authentication_error", "Invalid or missing Polaris API key.");
        const access = await polarAccessFor(session.userId);
        if (!access.use) {
            return compatError("permission_error", "This account is not allowed to use Polar.");
        }
        return {
            userId: session.userId,
            keyId: null,
            sessionId: session.id,
            access: { ...access, actingOrg: null },
            profile: null,
            urlTokenId: null,
            cache,
            orgId: null,
            scope: scopesFor(session.userId, null)
        };
    }
    if (!principal.scopes.includes("polar.use")) {
        return compatError(
            "permission_error",
            "This API key does not have the polar.use permission."
        );
    }
    const [access, binding] = await Promise.all([
        polarAccessFor(principal.userId),
        // A binding that cannot be read must not let the key through without
        // its profile's rules: the call fails instead.
        bindingForKey(principal.keyId).catch((error: unknown) => {
            console.error(
                "polar gateway: key binding lookup failed",
                error instanceof Error ? error.message : error
            );
            return undefined;
        })
    ]);
    if (!access.use) {
        return compatError("permission_error", "This account is not allowed to use Polar.");
    }
    if (binding === undefined)
        return compatError("api_error", "Polar could not read this key's settings. Try again.");
    if (!(await orgStillHeld(principal.userId, binding.orgId)))
        return compatError("permission_error", LEFT_ORG);
    return {
        userId: principal.userId,
        keyId: principal.keyId,
        sessionId: null,
        access: { ...access, actingOrg: binding.orgId },
        profile: binding.profile,
        urlTokenId: null,
        cache,
        orgId: binding.orgId,
        scope: scopesFor(principal.userId, binding.orgId)
    };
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
