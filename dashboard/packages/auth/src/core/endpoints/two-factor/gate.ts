/**
 * The hook that stands between a first factor and a session: an account with
 * the second factor armed gets a challenge instead, unless the browser holds
 * a pass, which is spent and replaced on every sign-in it admits.
 */

import type { Hook } from "../../router.js";
import { AuthError } from "../../errors.js";
import type { ContextInput } from "../../endpoint.js";
import { randomString, URL_SAFE } from "../../random.js";
import { findTwoFactor, issueTrustedDevice, type TwoFactorOptions } from "./shared.js";
import {
    ACCOUNT_ERRORS,
    deleteSessionCookie,
    expireCookie,
    type AccountEndpointContext
} from "../kit.js";
import {
    readTrustDeviceValue,
    TRUST_DEVICE_COOKIE,
    TRUST_DEVICE_MAX_AGE,
    TWO_FACTOR_COOKIE,
    TWO_FACTOR_COOKIE_MAX_AGE
} from "../../tokens.js";

const SIGN_IN_PATHS: ReadonlySet<string> = new Set([
    "/sign-in/email",
    "/sign-in/username",
    "/sign-in/phone-number"
]);

export function secondFactorGate(
    options: TwoFactorOptions,
    /** Further sign-ins the deployment holds to the same challenge. */
    alsoChallenged: (context: ContextInput) => boolean = () => false
): Hook {
    return {
        matcher: (context) => SIGN_IN_PATHS.has(context.path) || alsoChallenged(context),
        handler: async (raw) => {
            const ctx = raw as AccountEndpointContext;
            const issued = ctx.context.newSession;
            if (!issued?.user.twoFactorEnabled) return;
            const { store, secret } = ctx.context;
            const userId = issued.user.id;
            const trust = ctx.context.createAuthCookie(TRUST_DEVICE_COOKIE, {
                maxAge: TRUST_DEVICE_MAX_AGE
            });
            const held = await ctx.getSignedCookie(trust.name, secret);
            const pass = held ? readTrustDeviceValue(secret, userId, held) : null;
            if (pass) {
                const row = await store.findVerificationValue(pass.trustId);
                if (row && row.value === userId && (row.expiresAt as Date) > new Date()) {
                    await store.deleteVerificationByIdentifier(pass.trustId);
                    if (!(await issueTrustedDevice(ctx, userId))) expireCookie(ctx, trust);
                    return;
                }
            }
            if (held) expireCookie(ctx, trust);

            // The session the first factor made is taken back until the second answers.
            deleteSessionCookie(ctx, true);
            await store.deleteSession(issued.session.token);
            ctx.context.setNewSession(null);

            const cookie = ctx.context.createAuthCookie(TWO_FACTOR_COOKIE, {
                maxAge: TWO_FACTOR_COOKIE_MAX_AGE
            });
            const identifier = `2fa-${randomString(20, URL_SAFE)}`;
            const expiresAt = new Date(Date.now() + TWO_FACTOR_COOKIE_MAX_AGE * 1000);
            const failed = () =>
                AuthError.of(
                    "INTERNAL_SERVER_ERROR",
                    ACCOUNT_ERRORS.FAILED_TO_CREATE_VERIFICATION
                );
            const challenge = await store.createVerificationValue({
                identifier,
                value: userId,
                expiresAt
            });
            if (!challenge) throw failed();
            const row = await findTwoFactor(store, userId);
            const counter = await store.createVerificationValue({
                identifier: `2fa-attempts-${identifier}`,
                value: "0",
                expiresAt
            });
            if (!counter && row) {
                await store.deleteVerificationByIdentifier(identifier);
                throw failed();
            }
            await ctx.setSignedCookie(cookie.name, identifier, secret, cookie.attributes);
            const twoFactorMethods: string[] = [];
            if (row && row.verified !== false) twoFactorMethods.push("totp");
            if (options.sentCode) twoFactorMethods.push("otp");
            return { twoFactorRedirect: true, twoFactorMethods };
        }
    };
}
