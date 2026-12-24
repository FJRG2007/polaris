/**
 * An auth endpoint and the context its handler is given.
 *
 * A handler reads the request through the context (`body`, `query`, `params`,
 * `headers`, cookies) and answers by returning a value (`ctx.json`), throwing
 * an `AuthError` (`ctx.error`, `ctx.redirect`), and setting cookies or headers
 * on the way. Cookies set before a throw still go out with the error.
 *
 * A body or query schema is checked before the handler runs: a value that
 * fails is a 400 `VALIDATION_ERROR` naming each failing field as
 * `[body.field] message`, joined by `; `. Middlewares in `use` run after that
 * check, each adding what it returns to `ctx.context`.
 */

import { isTrustedOrigin } from "./origin.js";
import { copyHeaders, mergeHeader } from "./response.js";
import { AuthError, isAuthError, type ErrorBody, type StatusName } from "./errors.js";
import {
    readRequestCookies,
    readSignedCookie,
    serializeCookie,
    serializeSignedCookie,
    type CookieOptions
} from "./cookies.js";

export type Method = "GET" | "POST" | "PUT" | "PATCH" | "DELETE";

/** The validation half of a Standard Schema (zod and others implement it). */
export interface Schema<T = unknown> {
    readonly "~standard": {
        validate(value: unknown): StandardResult<T> | Promise<StandardResult<T>>;
    };
}

type StandardResult<T> =
    | { readonly value: T; readonly issues?: undefined }
    | {
          readonly issues: ReadonlyArray<{
              readonly message: string;
              readonly path?: ReadonlyArray<PropertyKey | { readonly key: PropertyKey }>;
          }>;
      };

/** What every handler finds in `ctx.context`, plus what the deployment adds. */
export interface AuthContext {
    readonly secret: string;
    readonly baseURL: string;
    readonly trustedOrigins: readonly string[];
    isTrustedOrigin(url: string, settings?: { allowRelativePaths?: boolean }): boolean;
    session: unknown;
    newSession: unknown;
    setNewSession(session: unknown): void;
    /** What the endpoint, or the last after-hook that answered, returned. */
    returned: unknown;
    responseHeaders: Headers | undefined;
    [key: string]: unknown;
}

export interface EndpointContext<B = any, Q = any> {
    readonly path: string;
    readonly method: string;
    readonly params: Record<string, string | undefined>;
    readonly body: B;
    readonly query: Q;
    readonly headers: Headers | undefined;
    readonly request: Request | undefined;
    readonly context: AuthContext;
    readonly responseHeaders: Headers;
    readonly responseStatus: number | undefined;
    getHeader(name: string): string | null;
    getCookie(name: string): string | null;
    getSignedCookie(name: string, secret: string): Promise<string | null | false>;
    setCookie(name: string, value: string, options?: CookieOptions): string;
    setSignedCookie(
        name: string,
        value: string,
        secret: string,
        options?: CookieOptions
    ): Promise<string>;
    setHeader(name: string, value: string): void;
    setStatus(status: number): void;
    json<T>(value: T): T;
    redirect(url: string): AuthError;
    error(status: StatusName | number, body?: ErrorBody, headers?: HeadersInit): AuthError;
}

export type Middleware = (ctx: EndpointContext) => Promise<unknown> | unknown;

export interface EndpointOptions {
    readonly method: Method | readonly Method[];
    readonly body?: Schema;
    readonly query?: Schema;
    readonly use?: readonly Middleware[];
    readonly metadata?: {
        /** Answer with `Cache-Control: no-store` and `Pragma: no-cache`. */
        readonly noStore?: boolean;
        /** Callable from the server only; never routed. */
        readonly serverOnly?: boolean;
        readonly allowedMediaTypes?: readonly string[];
    };
    /** Leave the request body unread. */
    readonly disableBody?: boolean;
}

export interface Endpoint {
    readonly path: string;
    readonly options: EndpointOptions;
    readonly handler: (ctx: EndpointContext) => Promise<unknown>;
}

export function defineEndpoint<B = any, Q = any>(
    path: string,
    options: EndpointOptions,
    handler: (ctx: EndpointContext<B, Q>) => Promise<unknown>
): Endpoint {
    if (/\/{2,}/.test(path)) throw new Error("An endpoint path cannot hold consecutive slashes");
    return { path, options, handler: handler as Endpoint["handler"] };
}

/** What a context is built from: the request as routed, or as a hook left it. */
export interface ContextInput {
    path: string;
    method: string;
    params: Record<string, string | undefined>;
    body: unknown;
    query: unknown;
    headers: Headers | undefined;
    request: Request | undefined;
    context: AuthContext;
}

/** The error a schema failure answers with. */
class ValidationFailure extends AuthError {}

async function validated(schema: Schema | undefined, value: unknown, part: "body" | "query") {
    if (!schema) return value;
    const result = await schema["~standard"].validate(value);
    if (!result.issues) return result.value;
    const message = result.issues
        .map((issue) => {
            const where = issue.path?.length
                ? `${part}.${issue.path
                      .map((key) => (typeof key === "object" ? String(key.key) : String(key)))
                      .join(".")}`
                : part;
            return `[${where}] ${issue.message}`;
        })
        .join("; ");
    throw new ValidationFailure(400, { message, code: "VALIDATION_ERROR" });
}

/** A handler's context over `input`, with response headers of its own. */
export function createContext(
    input: ContextInput,
    values: { body: unknown; query: unknown }
): EndpointContext {
    const responseHeaders = new Headers();
    let responseStatus: number | undefined;
    const cookieHeader = input.headers?.get("cookie") ?? input.request?.headers.get("cookie");
    const cookies = cookieHeader ? readRequestCookies(cookieHeader) : undefined;
    const requestHeaders = input.headers ?? input.request?.headers ?? null;
    return {
        path: input.path,
        method: input.method,
        params: input.params,
        body: values.body,
        query: values.query,
        headers: input.headers,
        request: input.request,
        context: input.context,
        responseHeaders,
        get responseStatus() {
            return responseStatus;
        },
        getHeader: (name) => requestHeaders?.get(name) ?? null,
        getCookie: (name) => cookies?.get(name) || null,
        getSignedCookie: async (name, secret) => {
            if (!cookies) return null;
            const read = readSignedCookie(cookies, name, secret);
            return read.status === "valid" ? read.value : read.status === "absent" ? null : false;
        },
        setCookie: (name, value, options) => {
            const line = serializeCookie(name, value, options);
            responseHeaders.append("set-cookie", line);
            return line;
        },
        setSignedCookie: async (name, value, secret, options) => {
            const line = serializeSignedCookie(name, value, secret, options);
            responseHeaders.append("set-cookie", line);
            return line;
        },
        setHeader: (name, value) => responseHeaders.set(name, value),
        setStatus: (status) => {
            responseStatus = status;
        },
        json: (value) => value,
        redirect: (url) => {
            responseHeaders.set("location", url);
            return new AuthError("FOUND", undefined, responseHeaders);
        },
        error: (status, body, headers) => new AuthError(status, body, headers)
    };
}

const PENDING_HEADERS = Symbol("auth.pending-headers");

/** The headers a handler or middleware had set when it threw, kept on the error. */
function holdHeaders(error: unknown, headers: Headers): void {
    if (isAuthError(error)) {
        Object.defineProperty(error, PENDING_HEADERS, {
            value: headers,
            enumerable: false,
            configurable: true
        });
    }
}

/** An error's own headers over the ones its handler had set before throwing. */
export function errorHeaders(error: AuthError): Headers {
    const pending = (error as unknown as Record<symbol, Headers | undefined>)[PENDING_HEADERS];
    const merged = new Headers();
    pending?.forEach((value, key) => merged.append(key, value));
    if (error.headers !== pending) {
        error.headers.forEach((value, key) => mergeHeader(merged, key, value));
    }
    return merged;
}

export interface Outcome {
    response: unknown;
    headers: Headers;
    status: number | undefined;
}

/** Run an endpoint over `input`: validation, its middlewares, then its handler. */
export async function runEndpoint(endpoint: Endpoint, input: ContextInput): Promise<Outcome> {
    const ctx = createContext(input, {
        body: await validated(endpoint.options.body, input.body, "body"),
        query: await validated(endpoint.options.query, input.query, "query")
    });
    for (const middleware of endpoint.options.use ?? []) {
        const result = await runMiddleware(middleware, {
            ...input,
            body: ctx.body,
            query: ctx.query
        });
        if (result.response && typeof result.response === "object")
            Object.assign(input.context, result.response);
        copyHeaders(ctx.responseHeaders, result.headers);
    }
    if (endpoint.options.metadata?.noStore) {
        ctx.setHeader("Cache-Control", "no-store");
        ctx.setHeader("Pragma", "no-cache");
    }
    try {
        const response = await endpoint.handler(ctx);
        return { response, headers: ctx.responseHeaders, status: ctx.responseStatus };
    } catch (error) {
        holdHeaders(error, ctx.responseHeaders);
        throw error;
    }
}

/** Run a middleware or hook over `input`: no validation, headers of its own. */
export async function runMiddleware(
    middleware: Middleware,
    input: ContextInput
): Promise<{ response: unknown; headers: Headers }> {
    const ctx = createContext(input, { body: input.body, query: input.query });
    try {
        return { response: await middleware(ctx), headers: ctx.responseHeaders };
    } catch (error) {
        holdHeaders(error, ctx.responseHeaders);
        throw error;
    }
}

/** A request's context: the deployment's values plus the slots the pipeline fills. */
export function createAuthContext(
    values: Pick<AuthContext, "secret" | "baseURL" | "trustedOrigins"> & Record<string, unknown>
): AuthContext {
    return {
        session: null,
        newSession: null,
        returned: undefined,
        responseHeaders: undefined,
        ...values,
        isTrustedOrigin(url, settings) {
            return isTrustedOrigin(this.trustedOrigins, url, settings);
        },
        setNewSession(session) {
            this.newSession = session;
        }
    };
}
