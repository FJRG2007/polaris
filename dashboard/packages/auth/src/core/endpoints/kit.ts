/**
 * What the account endpoints share: the context they run in, the session
 * cookies they set and end, and the session lookup behind every endpoint that
 * needs a signed-in caller.
 *
 * Only the configuration Polaris runs is implemented: sessions live in the
 * database (no cookie cache, no secondary store), refresh is never deferred,
 * a session is never "too old" for an endpoint (`freshAge` 0), sign-up,
 * account deletion and email change are closed, and nothing sends a reset or
 * verification mail through these endpoints.
 */

import { parseCookieHeader } from "../cookies.js";
import { AuthError, type ErrorCode } from "../errors.js";
import type { AuthCookie, CookieOptions } from "../cookies.js";
import type { AuthStore, StoredSessionRow, StoredUser } from "../store.js";
import type { AuthContext, EndpointContext, Middleware } from "../endpoint.js";
import { readSessionOrFail, type SessionCookies, type SessionPolicy } from "../session.js";

export interface AccountLogger {
    error(message: string, ...details: unknown[]): void;
    warn(message: string, ...details: unknown[]): void;
    info(message: string, ...details: unknown[]): void;
}

export interface PasswordHasher {
    hash(password: string): Promise<string>;
    verify(input: { hash: string; password: string }): Promise<boolean>;
}

export interface SessionPair {
    session: StoredSessionRow;
    user: StoredUser;
}

/** The deployment's values every account endpoint reads from `ctx.context`. */
export interface AccountContext extends AuthContext {
    readonly store: AuthStore;
    readonly policy: SessionPolicy;
    readonly authCookies: SessionCookies;
    createAuthCookie(stem: string, overrides?: CookieOptions): AuthCookie;
    readonly password: PasswordHasher & {
        readonly minPasswordLength: number;
        readonly maxPasswordLength: number;
    };
    readonly logger: AccountLogger;
    session: SessionPair | null;
    newSession: SessionPair | null;
}

export type AccountEndpointContext<B = any, Q = any> = EndpointContext<B, Q> & {
    readonly context: AccountContext;
};

/** Error codes the account endpoints answer with, as installed clients read them. */
export const ACCOUNT_ERRORS = {
    USER_NOT_FOUND: code("USER_NOT_FOUND", "User not found"),
    FAILED_TO_CREATE_SESSION: code("FAILED_TO_CREATE_SESSION", "Failed to create session"),
    FAILED_TO_GET_SESSION: code("FAILED_TO_GET_SESSION", "Failed to get session"),
    FAILED_TO_DELETE_USER: code("FAILED_TO_DELETE_USER", "Failed to delete user"),
    INVALID_PASSWORD: code("INVALID_PASSWORD", "Invalid password"),
    INVALID_EMAIL: code("INVALID_EMAIL", "Invalid email"),
    INVALID_EMAIL_OR_PASSWORD: code("INVALID_EMAIL_OR_PASSWORD", "Invalid email or password"),
    INVALID_USER: code("INVALID_USER", "Invalid user"),
    INVALID_TOKEN: code("INVALID_TOKEN", "Invalid token"),
    TOKEN_EXPIRED: code("TOKEN_EXPIRED", "Token expired"),
    FAILED_TO_GET_USER_INFO: code("FAILED_TO_GET_USER_INFO", "Failed to get user info"),
    PASSWORD_TOO_SHORT: code("PASSWORD_TOO_SHORT", "Password too short"),
    PASSWORD_TOO_LONG: code("PASSWORD_TOO_LONG", "Password too long"),
    EMAIL_CAN_NOT_BE_UPDATED: code("EMAIL_CAN_NOT_BE_UPDATED", "Email can not be updated"),
    CHANGE_EMAIL_DISABLED: code("CHANGE_EMAIL_DISABLED", "Change email is disabled"),
    CREDENTIAL_ACCOUNT_NOT_FOUND: code("CREDENTIAL_ACCOUNT_NOT_FOUND", "Credential account not found"),
    VERIFICATION_EMAIL_NOT_ENABLED: code(
        "VERIFICATION_EMAIL_NOT_ENABLED",
        "Verification email isn't enabled"
    ),
    FAILED_TO_CREATE_VERIFICATION: code(
        "FAILED_TO_CREATE_VERIFICATION",
        "Unable to create verification"
    ),
    FIELD_NOT_ALLOWED: code("FIELD_NOT_ALLOWED", "Field not allowed to be set"),
    METHOD_NOT_ALLOWED_DEFER_SESSION_REQUIRED: code(
        "METHOD_NOT_ALLOWED_DEFER_SESSION_REQUIRED",
        "POST method requires deferSessionRefresh to be enabled in session config"
    ),
    BODY_MUST_BE_AN_OBJECT: code("BODY_MUST_BE_AN_OBJECT", "Body must be an object"),
    UNAUTHORIZED: code("UNAUTHORIZED", "Unauthorized")
} as const;

function code(value: string, message: string): ErrorCode {
    return { code: value, message };
}

const MULTI_MARKER = "_multi-";

/** Whether a cookie name is one of a device's extra session cookies. */
export function isDeviceSessionCookie(name: string): boolean {
    return name.includes(MULTI_MARKER);
}

/** The extra session cookie that names `token` on a device. */
export function deviceSessionCookieName(context: AccountContext, token: string): string {
    return `${context.authCookies.sessionToken.name}${MULTI_MARKER}${token.toLowerCase()}`;
}

function scrub(headers: Headers | undefined, name: string): void {
    if (!headers) return;
    const exact = `${name}=`;
    const chunk = `${name}.`;
    const lines = headers.getSetCookie();
    if (!lines.length) return;
    const kept = lines.filter((line) => !line.startsWith(exact) && !line.startsWith(chunk));
    if (kept.length === lines.length) return;
    headers.delete("set-cookie");
    for (const line of kept) headers.append("set-cookie", line);
}

/**
 * End a cookie. Any line already queued for it in this response, by this
 * handler or by an earlier stage, is dropped first, so a value set and ended
 * in one response never reaches the wire.
 */
export function expireCookie(ctx: AccountEndpointContext, cookie: AuthCookie): void {
    const targets = new Set([ctx.responseHeaders, ctx.context.responseHeaders]);
    for (const headers of targets) scrub(headers, cookie.name);
    ctx.setCookie(cookie.name, "", { ...cookie.attributes, maxAge: 0 });
}

function isChunkOf(cookie: string, name: string): boolean {
    if (!cookie.startsWith(`${name}.`)) return false;
    const suffix = cookie.slice(name.length + 1);
    const index = Number(suffix);
    return Number.isSafeInteger(index) && index >= 0 && String(index) === suffix;
}

/** End the leftover `session_data` cookie and each chunk of it the request holds. */
function endSessionDataChunks(ctx: AccountEndpointContext): void {
    const data = ctx.context.authCookies.sessionData;
    const header = ctx.headers?.get("cookie") || "";
    for (const name of parseCookieHeader(header).keys()) {
        if (name !== data.name && !isChunkOf(name, data.name)) continue;
        ctx.setCookie(name, "", { ...data.attributes, maxAge: 0 });
    }
}

/** End every session cookie; with `keepDontRemember` the remember choice stays. */
export function deleteSessionCookie(ctx: AccountEndpointContext, keepDontRemember = false): void {
    const cookies = ctx.context.authCookies;
    expireCookie(ctx, cookies.sessionToken);
    expireCookie(ctx, cookies.sessionData);
    endSessionDataChunks(ctx);
    if (!keepDontRemember) expireCookie(ctx, cookies.dontRemember);
}

/**
 * Hand the browser `pair`'s session: the signed token cookie, lasting the
 * session's lifetime unless the browser asked not to be remembered, and the
 * remember choice written or ended to match. The session becomes the
 * request's new session, which is what every later hook keys on.
 */
export async function setSessionCookie(
    ctx: AccountEndpointContext,
    pair: SessionPair,
    dontRemember?: boolean,
    overrides: CookieOptions = {}
): Promise<void> {
    const cookies = ctx.context.authCookies;
    const held = await ctx.getSignedCookie(cookies.dontRemember.name, ctx.context.secret);
    const forget = dontRemember !== undefined ? dontRemember : !!held;
    await ctx.setSignedCookie(cookies.sessionToken.name, pair.session.token, ctx.context.secret, {
        ...cookies.sessionToken.attributes,
        maxAge: forget ? undefined : ctx.context.policy.expiresIn,
        ...overrides
    });
    if (forget) {
        await ctx.setSignedCookie(
            cookies.dontRemember.name,
            "true",
            ctx.context.secret,
            cookies.dontRemember.attributes
        );
    } else if (held) expireCookie(ctx, cookies.dontRemember);
    ctx.context.setNewSession(pair);
}

/**
 * The `/get-session` answer for this request, as the endpoint gives it:
 * cookies ended or renewed on the way, a store failure a 500 and a session
 * lost mid-renewal a 401.
 */
export async function readRequestSession(
    ctx: AccountEndpointContext,
    options: { readonly disableRefresh?: boolean } = {}
): Promise<SessionPair | null> {
    ctx.context.session = null;
    const context = ctx.context;
    let result;
    try {
        result = await readSessionOrFail({
            cookieHeader: ctx.headers?.get("cookie") ?? null,
            secret: context.secret,
            policy: context.policy,
            store: context.store.sessions(),
            disableRefresh: options.disableRefresh
        });
    } catch (error) {
        ctx.context.session = null;
        if (error instanceof AuthError) {
            if (error.statusCode === 500) context.logger.error("INTERNAL_SERVER_ERROR", error.cause);
            const lines = error.headers.getSetCookie();
            error.headers.delete("set-cookie");
            for (const line of lines) ctx.responseHeaders.append("set-cookie", line);
        }
        throw error;
    }
    for (const line of result.setCookies) ctx.responseHeaders.append("set-cookie", line);
    if (result.status === "none") return null;
    const pair = { session: result.session, user: result.user };
    context.session = pair;
    if (result.renewed) context.setNewSession(pair);
    return pair;
}

/**
 * The caller's session, read once per request: what an earlier stage already
 * settled on, or the session the request carries. Any cookie the read changed
 * goes out with this response. A read that failed is no session.
 */
export async function sessionOf(
    ctx: AccountEndpointContext,
    options: { readonly disableRefresh?: boolean; readonly fresh?: boolean } = {}
): Promise<SessionPair | null> {
    if (options.fresh) ctx.context.session = null;
    if (ctx.context.session) return ctx.context.session;
    const lines = new Headers();
    const scoped = { ...ctx, responseHeaders: lines } as AccountEndpointContext;
    let pair: SessionPair | null;
    try {
        pair = await readRequestSession(scoped, options);
    } catch (error) {
        if (!(error instanceof AuthError)) throw error;
        ctx.context.session = null;
        return null;
    }
    for (const line of lines.getSetCookie()) ctx.responseHeaders.append("set-cookie", line);
    return pair;
}

function unauthorized(): AuthError {
    return AuthError.of("UNAUTHORIZED", ACCOUNT_ERRORS.UNAUTHORIZED);
}

/** Refuse a caller with no session; hand the endpoint the one it has. */
export const requireSession: Middleware = async (ctx) => {
    const session = await sessionOf(ctx as AccountEndpointContext);
    if (!session?.session) throw unauthorized();
    return { session };
};

/** The same, read afresh from the store whatever an earlier stage settled on. */
export const requireStoredSession: Middleware = async (ctx) => {
    const session = await sessionOf(ctx as AccountEndpointContext, { fresh: true });
    if (!session?.session) throw unauthorized();
    return { session };
};

export function assertPasswordNotTooShort(ctx: AccountEndpointContext, password: string): void {
    if (password.length < ctx.context.password.minPasswordLength) {
        ctx.context.logger.warn("Password is too short");
        throw AuthError.of("BAD_REQUEST", ACCOUNT_ERRORS.PASSWORD_TOO_SHORT);
    }
}

export function assertPasswordNotTooLong(ctx: AccountEndpointContext, password: string): void {
    if (password.length > ctx.context.password.maxPasswordLength) {
        ctx.context.logger.warn("Password is too long");
        throw AuthError.of("BAD_REQUEST", ACCOUNT_ERRORS.PASSWORD_TOO_LONG);
    }
}

/** A user row as an endpoint answers it. */
export function userOutput(user: StoredUser): Record<string, unknown> {
    return { ...user };
}

/**
 * `input` with `params` added to its query. Only an absolute URL or a path
 * from the root is accepted; anything else (a protocol-relative address that
 * would change host) is refused.
 */
export function appendQueryParams(input: string, params: URLSearchParams): string {
    const relative = input.startsWith("/");
    if (input.startsWith("//") || input.startsWith("/\\"))
        throw new TypeError("Expected an absolute or root-relative URL");
    const reference = "http://reference.invalid";
    const parsed = relative ? new URL(input, reference) : new URL(input);
    if (relative && parsed.origin !== reference)
        throw new TypeError("Expected an absolute or root-relative URL");
    const query = params.toString();
    if (!query) return input;
    const separator = parsed.search.endsWith("&") ? "" : "&";
    parsed.search = parsed.search ? `${parsed.search}${separator}${query}` : query;
    return relative ? parsed.href.slice(parsed.origin.length) : parsed.href;
}
