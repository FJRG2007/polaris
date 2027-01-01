/**
 * A code sent to the account. Only its hash is stored, with the number of
 * wrong answers beside it; checking spends the row and writes it back on a
 * refusal, so two answers at once cannot share an attempt.
 */

import { sameSecret } from "../../totp.js";
import { AuthError } from "../../errors.js";
import { hashOneTimeCode } from "../../tokens.js";
import { DIGITS, randomString } from "../../random.js";
import { object, optional, rules } from "../../schema.js";
import { defineEndpoint, type Endpoint } from "../../endpoint.js";
import { ACCOUNT_ERRORS, userOutput, type AccountEndpointContext } from "../kit.js";
import {
    assertNotLockedOut,
    findTwoFactor,
    MAX_CHALLENGE_ATTEMPTS,
    recordFailure,
    replaceSession,
    resetFailures,
    TWO_FACTOR_ERRORS,
    verifier,
    type TwoFactorOptions
} from "./shared.js";

export function sentCodeEndpoints(options: TwoFactorOptions): Endpoint[] {
    const send = defineEndpoint(
        "/two-factor/send-otp",
        {
            method: "POST",
            body: object({ trustDevice: optional(rules.boolean()) }, { optional: true })
        },
        async (raw) => {
            const ctx = raw as AccountEndpointContext;
            const settings = options.sentCode;
            if (!settings) {
                ctx.context.logger.error("A sent code was asked for and nothing can send one.");
                throw new AuthError("BAD_REQUEST", {
                    message: "otp isn't configured",
                    code: "OTP_NOT_CONFIGURED"
                });
            }
            const { user, key } = await verifier(ctx);
            const code = randomString(6, DIGITS);
            const stored = await ctx.context.store.createVerificationValue({
                identifier: `2fa-otp-${key}`,
                value: `${hashOneTimeCode(code)}:0`,
                expiresAt: new Date(Date.now() + settings.periodMinutes * 60_000)
            });
            if (!stored) {
                throw AuthError.of(
                    "INTERNAL_SERVER_ERROR",
                    ACCOUNT_ERRORS.FAILED_TO_CREATE_VERIFICATION
                );
            }
            try {
                await settings.send({ user, otp: code }, ctx);
            } catch (error) {
                ctx.context.logger.error("Failed to send two-factor OTP", error);
            }
            return { status: true };
        }
    );

    const verify = defineEndpoint(
        "/two-factor/verify-otp",
        {
            method: "POST",
            body: object({ code: rules.string(), trustDevice: optional(rules.boolean()) })
        },
        async (raw) => {
            const ctx = raw as AccountEndpointContext<{ code: string }>;
            const { store } = ctx.context;
            const answer = await verifier(ctx);
            const { user, current, key } = answer;
            const row = current ? null : await findTwoFactor(store, user.id);
            if (row) await assertNotLockedOut(store, row);
            const identifier = `2fa-otp-${key}`;
            const held = await store.consumeVerificationValue(identifier);
            if (!held) throw AuthError.of("BAD_REQUEST", TWO_FACTOR_ERRORS.OTP_HAS_EXPIRED);
            const [hash = "", counter = ""] = String(held.value).split(":");
            const allowed = options.sentCode?.allowedAttempts || MAX_CHALLENGE_ATTEMPTS;
            const attempts = parseInt(counter, 10) || 0;
            if (attempts >= allowed)
                throw AuthError.of("BAD_REQUEST", TWO_FACTOR_ERRORS.TOO_MANY_ATTEMPTS);
            if (sameSecret(hash, hashOneTimeCode(ctx.body.code))) {
                if (row) await resetFailures(store, row);
                if (user.twoFactorEnabled) return answer.valid();
                if (!current) {
                    throw AuthError.of("BAD_REQUEST", ACCOUNT_ERRORS.FAILED_TO_CREATE_SESSION);
                }
                const updated = await store.updateUser(user.id, { twoFactorEnabled: true });
                const next = await replaceSession(ctx, current.session, updated!);
                return { token: next.token, user: userOutput(updated!) };
            }
            const again = await store.findVerificationValue(identifier);
            if (!again || !(new Date(again.expiresAt as Date).getTime() > Date.now())) {
                await store.createVerificationValue({
                    identifier,
                    value: `${hash}:${attempts + 1}`,
                    expiresAt: held.expiresAt as Date,
                    createdAt: held.createdAt as Date
                });
            }
            if (row) await recordFailure(store, row);
            throw AuthError.of("UNAUTHORIZED", TWO_FACTOR_ERRORS.INVALID_CODE);
        }
    );

    return [send, verify];
}
