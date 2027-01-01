/**
 * Single-use recovery codes: a sealed JSON list, struck off one at a time by a
 * write that only lands while the list is still the one that was read.
 */

import { sameSecret } from "../../totp.js";
import { AuthError } from "../../errors.js";
import { seal, unseal } from "../../cipher.js";
import type { AuthStore } from "../../store.js";
import { assertAccountPassword } from "./password.js";
import { object, optional, rules } from "../../schema.js";
import { defineEndpoint, type Endpoint } from "../../endpoint.js";
import { LOWER_DIGITS_UPPER, randomString } from "../../random.js";
import { requireSession, userOutput, type AccountEndpointContext } from "../kit.js";
import {
    assertNotLockedOut,
    findTwoFactor,
    recordFailure,
    resetFailures,
    storedSession,
    TWO_FACTOR_ERRORS,
    verifier
} from "./shared.js";

export function newBackupCodes(): string[] {
    return Array.from({ length: 10 }, () => {
        const code = randomString(10, LOWER_DIGITS_UPPER);
        return `${code.slice(0, 5)}-${code.slice(5)}`;
    });
}

export function sealBackupCodes(secret: string, codes: readonly string[]): string {
    return seal(secret, JSON.stringify(codes));
}

/** Null when what is stored is not a list; throws when it does not open. */
function openBackupCodes(secret: string, sealed: string): string[] | null {
    const text = unseal(secret, sealed);
    try {
        const codes: unknown = JSON.parse(text);
        return Array.isArray(codes)
            ? codes.filter((code): code is string => typeof code === "string")
            : null;
    } catch {
        return null;
    }
}

/** An account's remaining codes, for trusted server code only: no route serves it. */
export async function viewBackupCodes(
    store: AuthStore,
    secret: string,
    userId: string
): Promise<string[]> {
    const row = await findTwoFactor(store, userId);
    if (!row) throw AuthError.of("BAD_REQUEST", TWO_FACTOR_ERRORS.BACKUP_CODES_NOT_ENABLED);
    const codes = openBackupCodes(secret, row.backupCodes);
    if (!codes) throw AuthError.of("BAD_REQUEST", TWO_FACTOR_ERRORS.INVALID_BACKUP_CODE);
    return codes;
}

interface VerifyBody {
    code: string;
    disableSession?: boolean;
    trustDevice?: boolean;
}

export const verifyBackupCodeEndpoint: Endpoint = defineEndpoint(
    "/two-factor/verify-backup-code",
    {
        method: "POST",
        body: object({
            code: rules.string(),
            disableSession: optional(rules.boolean()),
            trustDevice: optional(rules.boolean())
        })
    },
    async (raw) => {
        const ctx = raw as AccountEndpointContext<VerifyBody>;
        const { store, secret } = ctx.context;
        const answer = await verifier(ctx);
        const { user, current } = answer;
        const row = await findTwoFactor(store, user.id);
        if (!row) throw AuthError.of("BAD_REQUEST", TWO_FACTOR_ERRORS.BACKUP_CODES_NOT_ENABLED);
        if (!current) await assertNotLockedOut(store, row);
        const attempt = await answer.beginAttempt();
        let codes: string[] | null;
        try {
            codes = openBackupCodes(secret, row.backupCodes);
        } catch (error) {
            await attempt?.restore();
            throw error;
        }
        let matched = false;
        const left = (codes ?? []).filter((code) => {
            const same = sameSecret(code, ctx.body.code);
            matched ||= same;
            return !same;
        });
        if (!matched) {
            await attempt?.recordFailure();
            if (!current) await recordFailure(store, row);
            throw AuthError.of("UNAUTHORIZED", TWO_FACTOR_ERRORS.INVALID_BACKUP_CODE);
        }
        const written = await store.updateTwoFactor(
            { id: row.id, backupCodes: row.backupCodes },
            { backupCodes: sealBackupCodes(secret, left) }
        );
        if (!written) {
            throw new AuthError("CONFLICT", {
                message: "Failed to verify backup code. Please try again."
            });
        }
        if (!current) await resetFailures(store, row);
        if (!ctx.body.disableSession) return answer.valid();
        return { token: current?.session.token, user: userOutput(user) };
    }
);

export const generateBackupCodesEndpoint: Endpoint = defineEndpoint(
    "/two-factor/generate-backup-codes",
    { method: "POST", body: object({ password: rules.string() }), use: [requireSession] },
    async (raw) => {
        const ctx = raw as AccountEndpointContext<{ password: string }>;
        const { store, secret } = ctx.context;
        const { user } = await storedSession(ctx);
        const notEnabled = () =>
            AuthError.of("BAD_REQUEST", TWO_FACTOR_ERRORS.TWO_FACTOR_NOT_ENABLED);
        if (!user.twoFactorEnabled) throw notEnabled();
        await assertAccountPassword(ctx, user.id, ctx.body.password);
        const row = await findTwoFactor(store, user.id);
        if (!row) throw notEnabled();
        const codes = newBackupCodes();
        await store.updateTwoFactor({ id: row.id }, { backupCodes: sealBackupCodes(secret, codes) });
        return { status: true, backupCodes: codes };
    }
);
