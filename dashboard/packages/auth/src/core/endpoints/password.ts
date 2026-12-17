/**
 * Passwords: changing one, the reset link (whose mail Polaris never sends
 * through here, so asking for one is refused), setting a new one from a reset
 * token, and checking one against the signed-in account.
 *
 * - A new password is 10 to 128 characters.
 * - Changing it can end every other session, in which case the browser is
 *   handed a new one in the same response.
 * - A reset token is spent exactly once, in the same transaction as the write.
 */

import { AuthError } from "../errors.js";
import { checkCallbacks } from "../origin.js";
import { object, optional, rules } from "../schema.js";
import { defineEndpoint, type Endpoint, type Middleware } from "../endpoint.js";
import {
    ACCOUNT_ERRORS,
    assertPasswordNotTooLong,
    assertPasswordNotTooShort,
    requireStoredSession,
    setSessionCookie,
    userOutput,
    type AccountEndpointContext
} from "./kit.js";

/** Refuse a redirect target from the request that is not this deployment's. */
export function callbackCheck(read: (ctx: AccountEndpointContext) => unknown): Middleware {
    return (raw) => {
        const ctx = raw as AccountEndpointContext;
        if (!ctx.request) return;
        checkCallbacks(
            {
                request: ctx.request,
                trustedOrigins: ctx.context.trustedOrigins,
                skip: ctx.context.skipOriginCheck === true
            },
            read(ctx)
        );
    };
}

export const changePassword: Endpoint = defineEndpoint(
    "/change-password",
    {
        method: "POST",
        body: object({
            newPassword: rules.string(),
            currentPassword: rules.string(),
            revokeOtherSessions: optional(rules.boolean())
        }),
        use: [requireStoredSession]
    },
    async (raw) => {
        const ctx = raw as AccountEndpointContext<{
            newPassword: string;
            currentPassword: string;
            revokeOtherSessions?: boolean;
        }>;
        const { newPassword, currentPassword, revokeOtherSessions } = ctx.body;
        const { store, password } = ctx.context;
        const session = ctx.context.session!;
        assertPasswordNotTooShort(ctx, newPassword);
        assertPasswordNotTooLong(ctx, newPassword);
        assertPasswordNotTooLong(ctx, currentPassword);
        const account = await store.findCredentialAccount(session.user.id);
        if (!account || !account.password)
            throw AuthError.of("BAD_REQUEST", ACCOUNT_ERRORS.CREDENTIAL_ACCOUNT_NOT_FOUND);
        const hash = await password.hash(newPassword);
        if (!(await password.verify({ hash: String(account.password), password: currentPassword })))
            throw AuthError.of("BAD_REQUEST", ACCOUNT_ERRORS.INVALID_PASSWORD);
        const created = await store.transaction(async (tx) => {
            if (revokeOtherSessions) await tx.deleteUserSessions(session.user.id);
            await tx.updateAccount(String(account.id), { password: hash });
            if (!revokeOtherSessions) return null;
            const fresh = await tx.createSession(session.user.id, {
                headers: ctx.headers ?? ctx.request?.headers,
                context: ctx
            });
            if (!fresh) throw AuthError.of("INTERNAL_SERVER_ERROR", ACCOUNT_ERRORS.FAILED_TO_GET_SESSION);
            return fresh;
        });
        let token: string | null = null;
        if (created) {
            await setSessionCookie(ctx, { session: created, user: session.user });
            token = created.token;
        }
        return { token, user: userOutput(session.user) };
    }
);

export const requestPasswordReset: Endpoint = defineEndpoint(
    "/request-password-reset",
    {
        method: "POST",
        body: object({ email: rules.email(), redirectTo: optional(rules.string()) }),
        use: [callbackCheck((ctx) => (ctx.body as { redirectTo?: string }).redirectTo)]
    },
    async (raw) => {
        const ctx = raw as AccountEndpointContext;
        ctx.context.logger.error("Reset password isn't enabled.");
        throw new AuthError("BAD_REQUEST", {
            message: "Reset password isn't enabled",
            code: "RESET_PASSWORD_DISABLED"
        });
    }
);

function withQuery(base: URL, query: Record<string, string>): string {
    for (const [key, value] of Object.entries(query)) base.searchParams.set(key, value);
    return base.href;
}

export const resetPasswordCallback: Endpoint = defineEndpoint(
    "/reset-password/:token",
    {
        method: "GET",
        query: object({ callbackURL: rules.string() }),
        use: [callbackCheck((ctx) => (ctx.query as { callbackURL?: string }).callbackURL)]
    },
    async (raw) => {
        const ctx = raw as AccountEndpointContext<unknown, { callbackURL: string }>;
        const { token } = ctx.params;
        const { callbackURL } = ctx.query;
        const baseURL = ctx.context.baseURL;
        const failed = () =>
            ctx.redirect(
                withQuery(
                    callbackURL ? new URL(callbackURL, baseURL) : new URL(`${baseURL}/error`),
                    { error: "INVALID_TOKEN" }
                )
            );
        if (!token || !callbackURL) throw failed();
        const verification = await ctx.context.store.findVerificationValue(`reset-password:${token}`);
        if (!verification || (verification.expiresAt as Date) < new Date()) throw failed();
        throw ctx.redirect(withQuery(new URL(callbackURL, baseURL), { token }));
    }
);

export const resetPassword: Endpoint = defineEndpoint(
    "/reset-password",
    {
        method: "POST",
        query: object({ token: optional(rules.string()) }, { optional: true }),
        body: object({ newPassword: rules.string(), token: optional(rules.string()) })
    },
    async (raw) => {
        const ctx = raw as AccountEndpointContext<
            { newPassword: string; token?: string },
            { token?: string } | undefined
        >;
        const { store, password } = ctx.context;
        const token = ctx.body.token || ctx.query?.token;
        if (!token) throw AuthError.of("BAD_REQUEST", ACCOUNT_ERRORS.INVALID_TOKEN);
        const { newPassword } = ctx.body;
        assertPasswordNotTooShort(ctx, newPassword);
        assertPasswordNotTooLong(ctx, newPassword);
        const id = `reset-password:${token}`;
        const verification = await store.findVerificationValue(id);
        if (!verification || (verification.expiresAt as Date) < new Date())
            throw AuthError.of("BAD_REQUEST", ACCOUNT_ERRORS.INVALID_TOKEN);
        const userId = String(verification.value);
        const user = await store.findUserById(userId);
        if (!user) throw AuthError.of("BAD_REQUEST", ACCOUNT_ERRORS.USER_NOT_FOUND);
        const hash = await password.hash(newPassword);
        await store.transaction(async (tx) => {
            if (!(await tx.consumeVerificationValue(id)))
                throw AuthError.of("BAD_REQUEST", ACCOUNT_ERRORS.INVALID_TOKEN);
            if (!(await tx.findCredentialAccount(userId))) {
                await tx.linkAccount({
                    userId,
                    providerId: "credential",
                    accountId: userId,
                    password: hash
                });
                return;
            }
            await tx.updatePassword(userId, hash);
        });
        return { status: true };
    }
);

export const verifyPassword: Endpoint = defineEndpoint(
    "/verify-password",
    { method: "POST", body: object({ password: rules.string() }), use: [requireStoredSession] },
    async (raw) => {
        const ctx = raw as AccountEndpointContext<{ password: string }>;
        const { store, password: hasher } = ctx.context;
        const { password } = ctx.body;
        assertPasswordNotTooLong(ctx, password);
        const account = await store.findCredentialAccount(ctx.context.session!.user.id);
        const current = account?.password;
        const valid = !!account && !!current && (await hasher.verify({ hash: String(current), password }));
        if (!valid) throw AuthError.of("BAD_REQUEST", ACCOUNT_ERRORS.INVALID_PASSWORD);
        return { status: true };
    }
);
