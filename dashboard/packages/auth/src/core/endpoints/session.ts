/**
 * Reading and ending sessions: `/get-session`, `/list-sessions`, the three
 * revocations and `/update-session`.
 *
 * - `/get-session` answers the session the cookie names, or `null`, never an
 *   error for "signed out"; it renews a session due for it and ends the
 *   cookies of one that is gone. `POST` is refused (refresh is never deferred).
 * - The rest need a signed-in caller; the revocations read the session afresh
 *   from the store.
 */

import { AuthError } from "../errors.js";
import { defineEndpoint, type Endpoint } from "../endpoint.js";
import { object, record, rules } from "../schema.js";
import {
    ACCOUNT_ERRORS,
    deleteSessionCookie,
    readRequestSession,
    requireSession,
    requireStoredSession,
    type AccountEndpointContext
} from "./kit.js";

/** `?disableRefresh=` and `?disableCookieCache=` read as any non-empty value. */
function flag(value: unknown): boolean | undefined {
    if (value === undefined) return undefined;
    return Boolean(value);
}

export const getSession: Endpoint = defineEndpoint(
    "/get-session",
    { method: ["GET", "POST"], disableBody: true },
    async (raw) => {
        const ctx = raw as AccountEndpointContext;
        ctx.setHeader("cache-control", "no-store");
        ctx.setHeader("pragma", "no-cache");
        ctx.context.session = null;
        if (ctx.method === "POST") {
            throw AuthError.of(
                "METHOD_NOT_ALLOWED",
                ACCOUNT_ERRORS.METHOD_NOT_ALLOWED_DEFER_SESSION_REQUIRED
            );
        }
        const query = (ctx.query ?? {}) as Record<string, unknown>;
        const pair = await readRequestSession(ctx, {
            disableRefresh: flag(query.disableRefresh)
        });
        return pair ? { session: pair.session, user: pair.user } : null;
    }
);

export const listSessions: Endpoint = defineEndpoint(
    "/list-sessions",
    { method: "GET", use: [requireSession] },
    async (raw) => {
        const ctx = raw as AccountEndpointContext;
        try {
            const now = new Date();
            const sessions = await ctx.context.store.listSessions(ctx.context.session!.user.id);
            return sessions.filter((session) => session.expiresAt > now);
        } catch (error) {
            ctx.context.logger.error(String(error), error);
            throw new AuthError("INTERNAL_SERVER_ERROR");
        }
    }
);

function internalError(ctx: AccountEndpointContext, error: unknown): AuthError {
    const name =
        error && typeof error === "object" && "name" in error ? String(error.name) : "";
    ctx.context.logger.error(name, error);
    return new AuthError("INTERNAL_SERVER_ERROR", {
        message: "Internal Server Error",
        code: "INTERNAL_SERVER_ERROR"
    });
}

export const revokeSession: Endpoint = defineEndpoint(
    "/revoke-session",
    { method: "POST", body: object({ token: rules.string() }), use: [requireStoredSession] },
    async (raw) => {
        const ctx = raw as AccountEndpointContext<{ token: string }>;
        const { store, session } = ctx.context;
        const token = ctx.body.token;
        if ((await store.findSession(token))?.session.userId === session!.user.id) {
            try {
                await store.deleteSession(token);
            } catch (error) {
                throw internalError(ctx, error);
            }
            if (await store.findSession(token)) return { status: false };
        }
        if (token === session!.session.token) deleteSessionCookie(ctx);
        return { status: true };
    }
);

export const revokeSessions: Endpoint = defineEndpoint(
    "/revoke-sessions",
    { method: "POST", use: [requireStoredSession] },
    async (raw) => {
        const ctx = raw as AccountEndpointContext;
        try {
            await ctx.context.store.deleteUserSessions(ctx.context.session!.user.id);
        } catch (error) {
            throw internalError(ctx, error);
        }
        deleteSessionCookie(ctx);
        return { status: true };
    }
);

export const revokeOtherSessions: Endpoint = defineEndpoint(
    "/revoke-other-sessions",
    { method: "POST", use: [requireStoredSession] },
    async (raw) => {
        const ctx = raw as AccountEndpointContext;
        const session = ctx.context.session!;
        if (!session.user) throw AuthError.of("UNAUTHORIZED", ACCOUNT_ERRORS.UNAUTHORIZED);
        const now = new Date();
        const others = (await ctx.context.store.listSessions(session.user.id))
            .filter((row) => row.expiresAt > now)
            .filter((row) => row.token !== session.session.token);
        await Promise.all(others.map((row) => ctx.context.store.deleteSession(row.token)));
        return { status: true };
    }
);

/** Sessions carry no fields of Polaris's own, so there is never anything to update. */
export const updateSession: Endpoint = defineEndpoint(
    "/update-session",
    { method: "POST", body: record(), use: [requireSession] },
    async (raw) => {
        const ctx = raw as AccountEndpointContext;
        if (typeof ctx.body !== "object" || Array.isArray(ctx.body))
            throw AuthError.of("BAD_REQUEST", ACCOUNT_ERRORS.BODY_MUST_BE_AN_OBJECT);
        throw new AuthError("BAD_REQUEST", { message: "No fields to update" });
    }
);
