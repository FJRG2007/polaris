/**
 * Several accounts on one browser: one signed `<session cookie>_multi-<token>`
 * cookie per session it holds, and the ordinary session cookie moved between
 * them. Every path that hands out or moves a token is sealed from HTTP.
 *
 * Only a cookie signed with this deployment's secret can name a session here.
 */

import { object, rules } from "../schema.js";
import { AuthError, type ErrorCode } from "../errors.js";
import type { StoredSessionRow, StoredUser } from "../store.js";
import { notFound, sealedFromHttp, type EndpointPlugin } from "./plugin.js";
import { defineEndpoint, type Endpoint, type Middleware } from "../endpoint.js";
import { SECURE_COOKIE_PREFIX, parseCookieHeader, parseSetCookieHeader } from "../cookies.js";
import {
    deleteSessionCookie,
    deviceSessionCookieName,
    expireCookie,
    isDeviceSessionCookie,
    requireSession,
    setSessionCookie,
    userOutput,
    type AccountEndpointContext
} from "./kit.js";

const LIST_PATH = "/multi-session/list-device-sessions";
const SET_ACTIVE_PATH = "/multi-session/set-active";
const REVOKE_PATH = "/multi-session/revoke";
export const ENROLL_PATH = "/polaris/device-accounts/enroll";

const INVALID_SESSION_TOKEN: ErrorCode = {
    code: "INVALID_SESSION_TOKEN",
    message: "Invalid session token"
};

function invalidToken(): AuthError {
    return AuthError.of("UNAUTHORIZED", INVALID_SESSION_TOKEN);
}

type Pair = { session: StoredSessionRow; user: StoredUser };

/** The device cookies the request holds whose signature checks out, in order. */
async function heldCookies(
    ctx: AccountEndpointContext
): Promise<{ name: string; token: string }[]> {
    const names = parseCookieHeader(ctx.headers?.get("cookie") ?? "").keys();
    const held: { name: string; token: string }[] = [];
    for (const name of names) {
        if (!isDeviceSessionCookie(name)) continue;
        const token = await ctx.getSignedCookie(name, ctx.context.secret);
        if (typeof token === "string") held.push({ name, token });
    }
    return held;
}

const live = (pair: Pair) => new Date(pair.session.expiresAt) > new Date();

const listDeviceSessions: Endpoint = defineEndpoint(LIST_PATH, { method: "GET" }, async (raw) => {
    const ctx = raw as AccountEndpointContext;
    const tokens = (await heldCookies(ctx)).map((cookie) => cookie.token);
    if (!tokens.length) return [];
    const pairs = await ctx.context.store.findSessions(tokens, { onlyActive: true });
    const byUser = new Map<string, Pair>();
    for (const pair of pairs.filter(live)) {
        if (!byUser.has(pair.user.id)) byUser.set(pair.user.id, pair);
    }
    return [...byUser.values()].map((pair) => ({
        session: pair.session,
        user: userOutput(pair.user)
    }));
});

const tokenBody = object({ sessionToken: rules.string() });

const setActiveSession: Endpoint = defineEndpoint(
    SET_ACTIVE_PATH,
    { method: "POST", body: tokenBody },
    async (raw) => {
        const ctx = raw as AccountEndpointContext<{ sessionToken: string }>;
        const name = deviceSessionCookieName(ctx.context, ctx.body.sessionToken);
        const token = await ctx.getSignedCookie(name, ctx.context.secret);
        if (!token) throw invalidToken();
        const pair = await ctx.context.store.findSession(token);
        if (!pair || new Date(pair.session.expiresAt) < new Date()) {
            expireCookie(ctx, {
                name,
                attributes: ctx.context.authCookies.sessionToken.attributes
            });
            throw invalidToken();
        }
        await setSessionCookie(ctx, pair);
        return { session: pair.session, user: userOutput(pair.user) };
    }
);

const revokeDeviceSession: Endpoint = defineEndpoint(
    REVOKE_PATH,
    { method: "POST", body: tokenBody, use: [requireSession] },
    async (raw) => {
        const ctx = raw as AccountEndpointContext<{ sessionToken: string }>;
        const { store, secret, authCookies } = ctx.context;
        const name = deviceSessionCookieName(ctx.context, ctx.body.sessionToken);
        const token = await ctx.getSignedCookie(name, secret);
        if (!token) throw invalidToken();
        await store.deleteSession(token);
        expireCookie(ctx, { name, attributes: authCookies.sessionToken.attributes });
        if (ctx.context.session?.session.token !== token) return { status: true };
        // The active account went: hand the browser to the next it still holds.
        const tokens = (await heldCookies(ctx)).map((cookie) => cookie.token);
        const next = (await store.findSessions(tokens)).filter(live)[0];
        if (next) await setSessionCookie(ctx, next);
        else deleteSessionCookie(ctx);
        return { status: true };
    }
);

const enrollDeviceAccount: Endpoint = defineEndpoint(
    ENROLL_PATH,
    { method: "POST", use: [requireSession] },
    async (raw) => {
        const ctx = raw as AccountEndpointContext;
        if (ctx.request) throw notFound();
        const token = ctx.context.session!.session.token;
        await ctx.setSignedCookie(
            deviceSessionCookieName(ctx.context, token),
            token,
            ctx.context.secret,
            ctx.context.authCookies.sessionToken.attributes
        );
        return { enrolled: true };
    }
);

/**
 * After any request that made a session: give it its own cookie, and end the
 * older session the browser held for the same account.
 */
function rememberSignIn(maximumSessions: number): Middleware {
    return async (raw) => {
        const ctx = raw as AccountEndpointContext;
        const issued = ctx.context.responseHeaders?.get("set-cookie");
        if (!issued) return;
        const fresh = ctx.context.newSession;
        if (!fresh) return;
        const { store, secret, authCookies } = ctx.context;
        const session = authCookies.sessionToken;
        const token = fresh.session.token;
        const name = deviceSessionCookieName(ctx.context, token);
        const cookies = parseCookieHeader(ctx.headers?.get("cookie") || "");
        if (parseSetCookieHeader(issued).get(name) || cookies.get(name)) return;
        const names = [...cookies.keys()].filter(isDeviceSessionCookie);
        const replaced: string[] = [];
        for (const held of names) {
            const old = await ctx.getSignedCookie(held, secret);
            if (!old) continue;
            if ((await store.findSession(old))?.user.id !== fresh.user.id) continue;
            replaced.push(old);
            ctx.setCookie(held, "", { ...session.attributes, maxAge: 0 });
        }
        if (replaced.length) await store.deleteSessions(replaced);
        const total = names.length - replaced.length + (issued.includes(session.name) ? 1 : 0);
        if (total > maximumSessions) return;
        await ctx.setSignedCookie(name, token, secret, session.attributes);
    };
}

/** Signing out ends every account on the browser. */
const forgetEveryAccount: Middleware = async (raw) => {
    const ctx = raw as AccountEndpointContext;
    if (!ctx.headers?.get("cookie")) return;
    const held = await heldCookies(ctx);
    const prefix = SECURE_COOKIE_PREFIX.toLowerCase();
    for (const cookie of held) {
        expireCookie(ctx, {
            name: cookie.name.toLowerCase().replace(prefix, SECURE_COOKIE_PREFIX),
            attributes: ctx.context.authCookies.sessionToken.attributes
        });
    }
    if (held.length) await ctx.context.store.deleteSessions(held.map((cookie) => cookie.token));
};

/** `maximumSessions` is how many accounts one browser may hold at once. */
export function multiSessionEndpoints(options: { maximumSessions: number }): EndpointPlugin {
    return {
        endpoints: [listDeviceSessions, setActiveSession, revokeDeviceSession, enrollDeviceAccount],
        before: [sealedFromHttp(new Set([LIST_PATH, SET_ACTIVE_PATH, REVOKE_PATH, ENROLL_PATH]))],
        after: [
            { matcher: () => true, handler: rememberSignIn(options.maximumSessions) },
            { matcher: (ctx) => ctx.path === "/sign-out", handler: forgetEveryAccount }
        ]
    };
}
