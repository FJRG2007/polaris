/**
 * The auth endpoints served under `/api/auth/*`, with the request handling
 * every installed Polaris already answers by:
 *
 * 1. The rate limiter sees every request first, routed or not.
 * 2. Outside the base path, an empty path, `//` anywhere, a trailing slash the
 *    route does not have, an unknown path or a method the route does not
 *    serve: 404 with no body.
 * 3. The body is read as JSON (other media types are 415 unless an endpoint
 *    allows them; malformed JSON is 400); the query keeps repeated names as
 *    lists.
 * 4. The origin check runs on every state-changing request.
 * 5. Before-hooks run in order where their matcher says so. One may change
 *    what the endpoint sees (`{ context: {...} }`, merged in) or answer in its
 *    place (any other object).
 * 6. The endpoint runs. An `AuthError` it throws becomes its answer, with the
 *    cookies it had set.
 * 7. After-hooks run in order where their matcher says so, each seeing what was
 *    returned (`ctx.context.returned`) and able to replace it, including by
 *    throwing an `AuthError`.
 * 8. Cookies from every stage go out in the order they were set. An `AuthError`
 *    outside the endpoint answers as itself; anything else thrown is a bare 500.
 */

import { checkRequestOrigin } from "./origin.js";
import type { RateLimiter } from "./rate-limit.js";
import { AuthError, isAuthError } from "./errors.js";
import { mergeHeader, toResponse } from "./response.js";
import {
    errorHeaders,
    runEndpoint,
    runMiddleware,
    type AuthContext,
    type ContextInput,
    type Endpoint,
    type Middleware,
    type Outcome
} from "./endpoint.js";

export interface Hook {
    readonly matcher: (ctx: ContextInput) => boolean;
    readonly handler: Middleware;
}

export interface Logger {
    error(message: string, ...details: unknown[]): void;
}

export interface RouterOptions {
    /** Where the endpoints are served from, e.g. `/api/auth`. */
    readonly basePath: string;
    readonly endpoints: readonly Endpoint[];
    readonly hooks?: { readonly before?: readonly Hook[]; readonly after?: readonly Hook[] };
    /** The context one request's handlers share; resolved before anything else. */
    readonly context: (request: Request) => Promise<AuthContext>;
    readonly rateLimiter?: RateLimiter;
    /** True only where the environment says so (`defaultSkipOriginCheck`). */
    readonly skipOriginCheck: boolean;
    readonly allowedMediaTypes?: readonly string[];
    readonly logger?: Logger;
}

interface Node {
    readonly fixed: Map<string, Node>;
    param?: Node;
    readonly methods: Map<string, { endpoint: Endpoint; params: [number, string][] }>;
}

function node(): Node {
    return { fixed: new Map(), methods: new Map() };
}

function segmentsOf(path: string): string[] {
    const segments = path.split("/");
    segments.shift();
    if (segments[segments.length - 1] === "") segments.pop();
    return segments;
}

/** Path segments matched literally, `:name` matching any one segment, literal first. */
function routeTable(endpoints: readonly Endpoint[]) {
    const root = node();
    for (const endpoint of endpoints) {
        if (endpoint.options.metadata?.serverOnly) continue;
        const methods = Array.isArray(endpoint.options.method)
            ? endpoint.options.method
            : [endpoint.options.method];
        const segments = segmentsOf(endpoint.path);
        const params: [number, string][] = [];
        let at = root;
        segments.forEach((segment, index) => {
            if (segment.startsWith(":")) {
                params.push([index, segment.slice(1)]);
                at = at.param ??= node();
            } else {
                let next = at.fixed.get(segment);
                if (!next) at.fixed.set(segment, (next = node()));
                at = next;
            }
        });
        for (const method of methods) {
            if (!at.methods.has(method)) at.methods.set(method, { endpoint, params });
        }
    }

    const walk = (
        at: Node,
        method: string,
        segments: string[],
        index: number
    ): { endpoint: Endpoint; params: [number, string][] } | undefined => {
        if (index === segments.length) return at.methods.get(method);
        const fixed = at.fixed.get(segments[index]!);
        const literal = fixed && walk(fixed, method, segments, index + 1);
        if (literal) return literal;
        return at.param && walk(at.param, method, segments, index + 1);
    };

    return (method: string, path: string) => {
        const trimmed = path.endsWith("/") ? path.slice(0, -1) : path;
        const segments = segmentsOf(trimmed);
        const found = walk(root, method, segments, 0);
        if (!found) return undefined;
        const params: Record<string, string | undefined> = {};
        for (const [index, name] of found.params) params[name] = segments[index];
        return { endpoint: found.endpoint, params };
    };
}

const JSON_TYPE = /^application\/([a-z0-9.+-]*\+)?json/i;

async function readBody(request: Request, allowed: readonly string[]): Promise<unknown> {
    const contentType = request.headers.get("content-type") || "";
    const type = contentType.toLowerCase();
    if (!request.body) return undefined;
    if (allowed.length > 0) {
        const bare = type.split(";")[0]!.trim();
        if (!allowed.some((entry) => bare === entry.toLowerCase().trim())) {
            if (!type) {
                const reader = request.body.getReader();
                const first = await reader.read().catch(() => null);
                reader.releaseLock();
                if (first?.done) return undefined;
                throw new AuthError(415, {
                    message: `Content-Type is required. Allowed types: ${allowed.join(", ")}`,
                    code: "UNSUPPORTED_MEDIA_TYPE"
                });
            }
            throw new AuthError(415, {
                message: `Content-Type "${contentType}" is not allowed. Allowed types: ${allowed.join(", ")}`,
                code: "UNSUPPORTED_MEDIA_TYPE"
            });
        }
    }
    if (JSON_TYPE.test(type)) {
        try {
            return await request.json();
        } catch (error) {
            if (error instanceof SyntaxError) {
                throw new AuthError(400, {
                    message: "Invalid JSON in request body",
                    code: "BAD_REQUEST"
                });
            }
            throw error;
        }
    }
    if (type.includes("application/x-www-form-urlencoded")) {
        const result: Record<string, string> = {};
        (await request.formData()).forEach((value, key) => {
            result[key] = value.toString();
        });
        return result;
    }
    if (type.includes("multipart/form-data")) {
        const result: Record<string, unknown> = {};
        (await request.formData()).forEach((value, key) => {
            result[key] = value;
        });
        return result;
    }
    if (type.includes("text/plain")) return request.text();
    if (type.includes("application/octet-stream")) return request.arrayBuffer();
    if (type.includes("application/pdf") || type.includes("image/") || type.includes("video/"))
        return request.blob();
    if (type.includes("application/stream") || request.body instanceof ReadableStream)
        return request.body;
    return request.text();
}

function readQuery(url: URL): Record<string, string | string[]> {
    const query: Record<string, string | string[]> = {};
    url.searchParams.forEach((value, key) => {
        const held = query[key];
        if (held === undefined) query[key] = value;
        else if (Array.isArray(held)) held.push(value);
        else query[key] = [held, value];
    });
    return query;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
    if (value === null || typeof value !== "object") return false;
    const prototype = Object.getPrototypeOf(value);
    if (
        prototype !== null &&
        prototype !== Object.prototype &&
        Object.getPrototypeOf(prototype) !== null
    )
        return false;
    if (Symbol.iterator in value) return false;
    if (Symbol.toStringTag in value)
        return Object.prototype.toString.call(value) === "[object Module]";
    return true;
}

/** `defaults` with `base` laid over it: nested objects merged, lists replaced, nulls skipped. */
function overlay<T>(base: Record<string, unknown>, defaults: T): T {
    if (!isPlainObject(defaults)) return overlay(base, {} as T);
    const out: Record<string, unknown> = { ...defaults };
    for (const key of Object.keys(base)) {
        if (key === "__proto__" || key === "constructor") continue;
        const value = base[key];
        if (value === null || value === undefined) continue;
        if (Array.isArray(value) && Array.isArray(out[key])) out[key] = value;
        else if (isPlainObject(value) && isPlainObject(out[key]))
            out[key] = overlay(value, out[key]);
        else out[key] = value;
    }
    return out as T;
}

function collect(context: AuthContext, headers: Headers | null | undefined): void {
    headers?.forEach((value, key) => {
        context.responseHeaders ??= new Headers();
        mergeHeader(context.responseHeaders, key, value);
    });
}

const NOT_FOUND = () => new Response(null, { status: 404, statusText: "Not Found" });

export interface AuthRouter {
    readonly handle: (request: Request) => Promise<Response>;
    /** Run one endpoint through the hook pipeline, as a routed request would. */
    readonly dispatch: (endpoint: Endpoint, input: ContextInput) => Promise<Response>;
}

export function createAuthRouter(options: RouterOptions): AuthRouter {
    const find = routeTable(options.endpoints);
    const basePath =
        options.basePath && options.basePath !== "/" ? options.basePath.replace(/\/+$/, "") : "";
    const allowedMediaTypes = options.allowedMediaTypes ?? ["application/json"];
    const before = options.hooks?.before ?? [];
    const after = options.hooks?.after ?? [];

    async function dispatch(endpoint: Endpoint, input: ContextInput): Promise<Response> {
        let internal: ContextInput = {
            ...input,
            context: {
                ...input.context,
                returned: undefined,
                responseHeaders: undefined,
                session: input.context.session ?? null
            },
            path: endpoint.path,
            headers: input.headers ? new Headers(input.headers) : undefined
        };

        let changes: Record<string, unknown> = {};
        for (const hook of before) {
            let matched: boolean;
            try {
                matched = hook.matcher(internal);
            } catch (error) {
                options.logger?.error("An auth hook matcher failed:", error);
                throw new AuthError("INTERNAL_SERVER_ERROR", {
                    message:
                        "An error occurred during hook matcher execution. Check the logs for more details."
                });
            }
            if (!matched) continue;
            const result = await runMiddleware(hook.handler, internal);
            collect(internal.context, result.headers);
            const answer = result.response;
            if (answer && typeof answer === "object") {
                if ("context" in answer && typeof answer.context === "object") {
                    const { headers, ...rest } = answer.context as Record<string, unknown>;
                    if (headers instanceof Headers) {
                        const held = changes.headers as Headers | undefined;
                        if (held) headers.forEach((value, key) => held.set(key, value));
                        else changes.headers = headers;
                    }
                    changes = overlay(rest, changes);
                    continue;
                }
                return toResponse(answer, { headers: internal.context.responseHeaders });
            }
        }
        const { headers: changedHeaders, ...changedRest } = changes;
        if (changedHeaders) {
            internal.headers ??= new Headers();
            const target = internal.headers;
            (changedHeaders as Headers).forEach((value, key) => target.set(key, value));
        }
        internal = overlay(changedRest, internal);

        let outcome: Outcome;
        try {
            outcome = await runEndpoint(endpoint, internal);
        } catch (error) {
            if (!isAuthError(error)) throw error;
            outcome = { response: error, status: error.statusCode, headers: errorHeaders(error) };
        }
        internal.context.returned = outcome.response;
        collect(internal.context, outcome.headers);

        for (const hook of after) {
            if (!hook.matcher(internal)) continue;
            let result: { response: unknown; headers: Headers | null };
            try {
                result = await runMiddleware(hook.handler, internal);
            } catch (error) {
                if (!isAuthError(error)) throw error;
                result = { response: error, headers: errorHeaders(error) };
            }
            collect(internal.context, result.headers);
            if (result.response !== undefined) internal.context.returned = result.response;
        }
        const response =
            internal.context.returned !== undefined ? internal.context.returned : outcome.response;
        return toResponse(response, {
            headers: internal.context.responseHeaders ?? outcome.headers,
            status: outcome.status
        });
    }

    async function serve(request: Request, context: AuthContext): Promise<Response> {
        const url = new URL(request.url);
        let path: string;
        if (basePath) {
            if (!url.pathname.startsWith(`${basePath}/`)) return NOT_FOUND();
            path = url.pathname.slice(basePath.length);
        } else path = url.pathname;
        if (path.length === 0 || /\/{2,}/.test(path)) return NOT_FOUND();
        const route = find(request.method, path);
        if (!route || path.endsWith("/") !== route.endpoint.path.endsWith("/")) return NOT_FOUND();
        const query = readQuery(url);
        const { endpoint, params } = route;
        try {
            const body = endpoint.options.disableBody
                ? undefined
                : await readBody(
                      request,
                      endpoint.options.metadata?.allowedMediaTypes ?? allowedMediaTypes
                  );
            checkRequestOrigin({
                request,
                trustedOrigins: context.trustedOrigins,
                skip: options.skipOriginCheck,
                method: request.method,
                body,
                query
            });
            return await dispatch(endpoint, {
                path,
                method: request.method,
                params,
                body,
                query,
                headers: request.headers,
                request,
                context
            });
        } catch (error) {
            if (isAuthError(error)) {
                if (error.status === "INTERNAL_SERVER_ERROR")
                    options.logger?.error("An auth endpoint failed:", error);
                return toResponse(error);
            }
            options.logger?.error("An auth endpoint failed:", error);
            return new Response(null, { status: 500, statusText: "Internal Server Error" });
        }
    }

    return {
        dispatch,
        handle: async (request) => {
            const context = await options.context(request);
            const limited = options.rateLimiter?.check(request);
            if (limited) return limited;
            return serve(request, context);
        }
    };
}
