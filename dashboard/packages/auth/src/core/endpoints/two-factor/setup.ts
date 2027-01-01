/** Arming the second factor, reading its address again, and removing it. */

import { totpUri } from "../../totp.js";
import { AuthError } from "../../errors.js";
import { seal, unseal } from "../../cipher.js";
import { randomString, URL_SAFE } from "../../random.js";
import { object, optional, rules } from "../../schema.js";
import { defineEndpoint, type Endpoint } from "../../endpoint.js";
import { newBackupCodes, sealBackupCodes } from "./backup-codes.js";
import { TRUST_DEVICE_COOKIE, TRUST_DEVICE_MAX_AGE } from "../../tokens.js";
import { assertAccountPassword, matchesPassword, invalidPassword } from "./password.js";
import {
    expireCookie,
    requireSession,
    requireStoredSession,
    type AccountEndpointContext
} from "../kit.js";
import {
    findTwoFactor,
    replaceSession,
    storedSession,
    TWO_FACTOR_ERRORS,
    type TwoFactorOptions
} from "./shared.js";

interface EnableBody {
    password: string;
    method: "otp" | "totp";
    issuer?: string;
}

export function enableEndpoint(options: TwoFactorOptions): Endpoint {
    return defineEndpoint(
        "/two-factor/enable",
        {
            method: "POST",
            body: object({
                password: rules.string(),
                method: optional(rules.oneOf(["otp", "totp"]), () => "totp"),
                issuer: optional(rules.string())
            }),
            use: [requireSession]
        },
        async (raw) => {
            const ctx = raw as AccountEndpointContext<EnableBody>;
            const { store, secret } = ctx.context;
            const { session, user } = await storedSession(ctx);
            const { password, method, issuer } = ctx.body;
            if (!password || !(await matchesPassword(ctx, user.id, password)))
                throw invalidPassword();
            if (method === "otp") {
                if (!options.sentCode)
                    throw AuthError.of("BAD_REQUEST", TWO_FACTOR_ERRORS.OTP_NOT_CONFIGURED);
                const updated = await store.updateUser(user.id, { twoFactorEnabled: true });
                await replaceSession(ctx, session, updated!);
                return { method: "otp" };
            }
            const existing = await findTwoFactor(store, user.id);
            if (existing && existing.verified !== false)
                throw AuthError.of("BAD_REQUEST", TWO_FACTOR_ERRORS.TOTP_ALREADY_ENABLED);
            const backupCodes = newBackupCodes();
            const authenticator = randomString(32, URL_SAFE);
            const data = {
                secret: seal(secret, authenticator),
                backupCodes: sealBackupCodes(secret, backupCodes),
                verified: false
            };
            if (existing) await store.updateTwoFactor({ id: existing.id }, data);
            else await store.createTwoFactor({ ...data, userId: user.id });
            return {
                method: "totp",
                totpURI: totpUri(authenticator, issuer || options.issuer, user.email),
                backupCodes
            };
        }
    );
}

export function totpUriEndpoint(options: TwoFactorOptions): Endpoint {
    return defineEndpoint(
        "/two-factor/get-totp-uri",
        { method: "POST", body: object({ password: rules.string() }), use: [requireSession] },
        async (raw) => {
            const ctx = raw as AccountEndpointContext<{ password: string }>;
            const { user } = ctx.context.session!;
            const row = await findTwoFactor(ctx.context.store, user.id);
            if (!row) throw AuthError.of("BAD_REQUEST", TWO_FACTOR_ERRORS.TOTP_NOT_ENABLED);
            const authenticator = unseal(ctx.context.secret, row.secret);
            await assertAccountPassword(ctx, user.id, ctx.body.password);
            return { totpURI: totpUri(authenticator, options.issuer, user.email) };
        }
    );
}

export const disableEndpoint: Endpoint = defineEndpoint(
    "/two-factor/disable",
    { method: "POST", body: object({ password: rules.string() }), use: [requireStoredSession] },
    async (raw) => {
        const ctx = raw as AccountEndpointContext<{ password: string }>;
        const { store, secret } = ctx.context;
        const { session, user } = ctx.context.session!;
        const { password } = ctx.body;
        if (!password || !(await matchesPassword(ctx, user.id, password))) throw invalidPassword();
        const updated = await store.updateUser(user.id, { twoFactorEnabled: false });
        await store.deleteTwoFactor(updated!.id);
        await replaceSession(ctx, session, updated!);
        const trust = ctx.context.createAuthCookie(TRUST_DEVICE_COOKIE, {
            maxAge: TRUST_DEVICE_MAX_AGE
        });
        const held = await ctx.getSignedCookie(trust.name, secret);
        if (held) {
            const [, trustId] = held.split("!");
            if (trustId) await store.deleteVerificationByIdentifier(trustId);
            expireCookie(ctx, trust);
        }
        return { status: true };
    }
);
