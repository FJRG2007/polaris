/**
 * Answering with an authenticator code. The first one a session answers with
 * arms the factor; at sign-in only an armed factor is accepted.
 */

import { unseal } from "../../cipher.js";
import { verifyTotp } from "../../totp.js";
import { AuthError } from "../../errors.js";
import type { AccountEndpointContext } from "../kit.js";
import { object, optional, rules } from "../../schema.js";
import { defineEndpoint, type Endpoint } from "../../endpoint.js";
import {
    assertNotLockedOut,
    findTwoFactor,
    recordFailure,
    replaceSession,
    resetFailures,
    TWO_FACTOR_ERRORS,
    verifier
} from "./shared.js";

export const verifyTotpEndpoint: Endpoint = defineEndpoint(
    "/two-factor/verify-totp",
    { method: "POST", body: object({ code: rules.string(), trustDevice: optional(rules.boolean()) }) },
    async (raw) => {
        const ctx = raw as AccountEndpointContext<{ code: string }>;
        const { store, secret } = ctx.context;
        const answer = await verifier(ctx);
        const { user, current } = answer;
        const notEnabled = () => AuthError.of("BAD_REQUEST", TWO_FACTOR_ERRORS.TOTP_NOT_ENABLED);
        const row = await findTwoFactor(store, user.id);
        if (!row) throw notEnabled();
        if (!current && row.verified === false) throw notEnabled();
        if (!current) await assertNotLockedOut(store, row);
        const attempt = await answer.beginAttempt();
        let matches: boolean;
        try {
            matches = verifyTotp(unseal(secret, row.secret), ctx.body.code);
        } catch (error) {
            await attempt?.restore();
            throw error;
        }
        if (!matches) {
            await attempt?.recordFailure();
            if (!current) await recordFailure(store, row);
            throw AuthError.of("UNAUTHORIZED", TWO_FACTOR_ERRORS.INVALID_CODE);
        }
        if (!current) await resetFailures(store, row);
        if (row.verified !== true) {
            if (current && !user.twoFactorEnabled) {
                const updated = await store.updateUser(user.id, { twoFactorEnabled: true });
                await replaceSession(ctx, current.session, updated!);
            }
            await store.updateTwoFactor({ id: row.id }, { verified: true });
        }
        return answer.valid();
    }
);
