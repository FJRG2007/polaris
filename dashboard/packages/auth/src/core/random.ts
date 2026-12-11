/**
 * Random identifiers in the alphabets the stored auth records already use:
 * session tokens (32 of `ALPHANUMERIC`), the second-factor challenge id
 * (`2fa-` + 20), the trust-device id (`trust-device-` + 32), QR device codes
 * (40 of `ALPHANUMERIC`) and their user codes (8 of `USER_CODE`).
 *
 * Every character is drawn uniformly: a byte outside the largest multiple of the
 * alphabet's length is thrown away rather than folded in, so no character is
 * likelier than another.
 */

import { randomFillSync } from "node:crypto";

export const LOWER = "abcdefghijklmnopqrstuvwxyz";
export const UPPER = "ABCDEFGHIJKLMNOPQRSTUVWXYZ";
export const DIGITS = "0123456789";

/** Session tokens, device codes, emailed-link tokens. */
export const ALPHANUMERIC = `${LOWER}${UPPER}${DIGITS}`;

/** Backup codes. */
export const LOWER_DIGITS_UPPER = `${LOWER}${DIGITS}${UPPER}`;

/** TOTP secrets and trust-device ids: also URL-safe. */
export const URL_SAFE = `${LOWER}${DIGITS}${UPPER}-_`;

/** What a person types from a screen: no 0/O, 1/I/L. */
export const USER_CODE = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

/** `length` characters drawn uniformly from `alphabet` (2 to 256 characters). */
export function randomString(length: number, alphabet: string): string {
    if (!Number.isInteger(length) || length <= 0)
        throw new Error("Length must be a positive integer.");
    if (alphabet.length < 2 || alphabet.length > 256)
        throw new Error("The alphabet needs 2 to 256 characters.");
    const ceiling = Math.floor(256 / alphabet.length) * alphabet.length;
    const pool = new Uint8Array(length * 2);
    let at = pool.length;
    let result = "";
    while (result.length < length) {
        if (at >= pool.length) {
            randomFillSync(pool);
            at = 0;
        }
        const byte = pool[at++] as number;
        if (byte < ceiling) result += alphabet[byte % alphabet.length];
    }
    return result;
}

/** A new session token, the shape every stored `Session.token` has. */
export function newSessionToken(): string {
    return randomString(32, ALPHANUMERIC);
}
