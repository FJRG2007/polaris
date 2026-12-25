/**
 * Signing in with an address and a password, signing out, and the closed
 * sign-up door.
 *
 * - A sign-in answers every failure - no such address, no password on the
 *   account, the wrong password - with the same 401, and hashes the password
 *   it was given even when there is nothing to check it against, so the time
 *   taken says nothing about which it was.
 * - A browser that asks not to be remembered gets a one-day session and a
 *   cookie that ends with the browser.
 * - Signing out ends the session row and every session cookie, and answers
 *   the same whether or not there was a session.
 */

import { AuthError } from "../errors.js";
import { checkFormOrigin } from "../origin.js";
import { defineEndpoint, type Endpoint, type Middleware } from "../endpoint.js";
import { isEmail, object, objectAndRecord, optional, rules } from "../schema.js";
import {
    ACCOUNT_ERRORS,
    assertPasswordNotTooLong,
    deleteSessionCookie,
    setSessionCookie,
    userOutput,
    type AccountEndpointContext
} from "./kit.js";

const FORM_OR_JSON = ["application/x-www-form-urlencoded", "application/json"];

/** A first sign-in has no cookie to be checked by; its request's origin is checked instead. */
export const formOriginCheck: Middleware = (raw) => {
    const ctx = raw as AccountEndpointContext;
    if (!ctx.request) return;
    checkFormOrigin({
        request: ctx.request,
        trustedOrigins: ctx.context.trustedOrigins,
        skip: ctx.context.skipOriginCheck === true
    });
};

interface SignInBody {
    email: string;
    password: string;
    callbackURL?: string;
    rememberMe?: boolean;
}

export const signInEmail: Endpoint = defineEndpoint(
    "/sign-in/email",
    {
        method: "POST",
        body: object({
            email: rules.string(),
            password: rules.string(),
            callbackURL: optional(rules.string()),
            rememberMe: optional(rules.boolean(), () => true)
        }),
        use: [formOriginCheck],
        metadata: { allowedMediaTypes: FORM_OR_JSON }
    },
    async (raw) => {
        const ctx = raw as AccountEndpointContext<SignInBody>;
        const { store, password: hasher, logger } = ctx.context;
        const { email, password } = ctx.body;
        if (!isEmail(email)) throw AuthError.of("BAD_REQUEST", ACCOUNT_ERRORS.INVALID_EMAIL);
        assertPasswordNotTooLong(ctx, password);
        const found = await store.findUserByEmail(email.toLowerCase(), { includeAccounts: true });
        const credential = found?.accounts.find(
            (account) => account.providerId === "credential" && account.accountId === found.user.id
        );
        if (!found || !credential) {
            await hasher.hash(password);
            logger.warn("User not found");
            throw AuthError.of("UNAUTHORIZED", ACCOUNT_ERRORS.INVALID_EMAIL_OR_PASSWORD);
        }
        const user = found.user;
        const current = credential.password;
        if (!current) {
            await hasher.hash(password);
            logger.warn("Password not found");
            throw AuthError.of("UNAUTHORIZED", ACCOUNT_ERRORS.INVALID_EMAIL_OR_PASSWORD);
        }
        if (!(await hasher.verify({ hash: String(current), password }))) {
            logger.warn("Invalid password");
            throw AuthError.of("UNAUTHORIZED", ACCOUNT_ERRORS.INVALID_EMAIL_OR_PASSWORD);
        }
        const forget = ctx.body.rememberMe === false;
        const session = await store.createSession(user.id, {
            dontRemember: forget,
            headers: ctx.headers ?? ctx.request?.headers,
            context: ctx
        });
        if (!session) {
            logger.error("Failed to create session");
            throw AuthError.of("UNAUTHORIZED", ACCOUNT_ERRORS.FAILED_TO_CREATE_SESSION);
        }
        await setSessionCookie(ctx, { session, user }, forget);
        if (ctx.body.callbackURL) ctx.setHeader("Location", ctx.body.callbackURL);
        return {
            redirect: !!ctx.body.callbackURL,
            token: session.token,
            url: ctx.body.callbackURL,
            user: userOutput(user)
        };
    }
);

export const signUpEmail: Endpoint = defineEndpoint(
    "/sign-up/email",
    {
        method: "POST",
        body: objectAndRecord({
            name: rules.string(),
            email: rules.email(),
            password: rules.string({ nonEmpty: true }),
            image: optional(rules.string()),
            callbackURL: optional(rules.string()),
            rememberMe: optional(rules.boolean())
        }),
        use: [formOriginCheck],
        metadata: { allowedMediaTypes: FORM_OR_JSON }
    },
    async () => {
        // Accounts are made server-side (the first admin, an invite); this door is shut.
        throw new AuthError("BAD_REQUEST", {
            message: "Email and password sign up is not enabled",
            code: "EMAIL_PASSWORD_SIGN_UP_DISABLED"
        });
    }
);

export const signOut: Endpoint = defineEndpoint(
    "/sign-out",
    {
        method: "POST",
        body: object(
            {
                callbackURL: optional(rules.string()),
                disableRedirect: optional(rules.boolean()),
                state: optional(rules.string())
            },
            { optional: true }
        )
    },
    async (raw) => {
        const ctx = raw as AccountEndpointContext;
        const { store, logger, authCookies, secret } = ctx.context;
        const token = await ctx.getSignedCookie(authCookies.sessionToken.name, secret);
        let current = null;
        if (token) {
            try {
                current = await store.findSession(token);
            } catch (error) {
                logger.error("Failed to read session from database", error);
            }
            try {
                await store.deleteSession(token);
            } catch (error) {
                logger.error("Failed to delete session from database", error);
            }
        }
        deleteSessionCookie(ctx);
        // No connected identity provider has a sign-out page of its own here,
        // so the accounts are looked at and nothing more comes of it.
        if (current) {
            try {
                await store.findAccounts(current.user.id);
            } catch (error) {
                logger.error("Failed to create provider logout URL", error);
            }
        }
        return { success: true };
    }
);
