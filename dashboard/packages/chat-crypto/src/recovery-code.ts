/**
 * The personal recovery code: the one way back into an account's key when every
 * device that held it is gone, with nothing from any administrator.
 *
 * Modelled on Signal's recovery key, Threema Safe, WhatsApp's 64-digit backup key
 * and 1Password's Emergency Kit: a random secret shown to the person once, kept
 * by them on paper or in a password manager, and never sent anywhere. The server
 * stores only the account key sealed under a key derived from it (an ordinary
 * lock envelope, `locks.ts`, kind "recovery-code"), so it holds nothing that
 * opens it and nothing small enough to guess.
 *
 *     code      = 160 random bits, 32 Crockford base32 characters in 8 groups
 *     lockKey   = PBKDF2-HMAC-SHA256(code, salt = label || userId,
 *                                    600 000 iterations, 256 bits)
 *     envelope  = sealAccountKey(AK, lockKey, { userId, "recovery-code", akVersion })
 *
 * 160 bits is already beyond any offline search; the stretching (OWASP's
 * PBKDF2-HMAC-SHA256 figure, native in every browser) is a second margin on
 * top. A new code replaces the envelope, so the old one opens nothing.
 */

import { canonical, owned, randomBytes } from "./bytes";
import { importLockSecret, openAccountKey, sealAccountKey, type LockBinding } from "./locks";

/** Crockford's base32: no I, L, O or U, so a code read off paper is not misread. */
const ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
export const RECOVERY_CODE_BYTES = 20;
export const RECOVERY_CODE_LENGTH = 32;
const GROUPS = /.{4}/g;
export const RECOVERY_CODE_ITERATIONS = 600_000;
export const RECOVERY_CODE_LOCK_ID = "recovery-code";
const LABEL = "polaris/chat-e2ee/recovery-code/v1";

/** Bytes as the printed code: 8 groups of 4, joined by hyphens. */
export function formatRecoveryCode(bytes: Uint8Array): string {
    if (bytes.length !== RECOVERY_CODE_BYTES) throw new RangeError("A recovery code is 20 bytes");
    let bits = 0;
    let value = 0;
    let out = "";
    for (const byte of bytes) {
        value = ((value << 8) | byte) & 0xfff;
        bits += 8;
        while (bits >= 5) {
            out += ALPHABET[(value >>> (bits - 5)) & 31];
            bits -= 5;
        }
    }
    return out.match(GROUPS)!.join("-");
}

/** A fresh code. Shown once; nothing here keeps it. */
export function generateRecoveryCode(): string {
    const bytes = randomBytes(RECOVERY_CODE_BYTES);
    try {
        return formatRecoveryCode(bytes);
    } finally {
        bytes.fill(0);
    }
}

/**
 * The canonical form of what somebody typed or scanned: case, spaces and hyphens
 * ignored, and the letters Crockford reads as digits (I, L as 1; O as 0) mapped.
 * Null for anything that is not exactly one code.
 */
export function normalizeRecoveryCode(typed: string): string | null {
    const cleaned = typed.toUpperCase().replace(/[\s-]/g, "").replace(/[IL]/g, "1").replace(/O/g, "0");
    if (cleaned.length !== RECOVERY_CODE_LENGTH) return null;
    for (const char of cleaned) if (!ALPHABET.includes(char)) return null;
    return cleaned.match(GROUPS)!.join("-");
}

function bindingFor(userId: string, akVersion: number): LockBinding {
    return { userId, kind: "recovery-code", lockId: RECOVERY_CODE_LOCK_ID, akVersion };
}

async function lockKeyFor(code: string, userId: string, iterations: number): Promise<CryptoKey> {
    const normalized = normalizeRecoveryCode(code);
    if (!normalized) throw new RangeError("Not a recovery code");
    const material = await crypto.subtle.importKey("raw", owned(new TextEncoder().encode(normalized)), "PBKDF2", false, ["deriveBits"]);
    const secret = new Uint8Array(
        await crypto.subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", salt: owned(canonical(LABEL, userId)), iterations }, material, 256)
    );
    try {
        return await importLockSecret(secret);
    } finally {
        secret.fill(0);
    }
}

/** The account key sealed under a recovery code, for the server to keep. */
export async function sealWithRecoveryCode(
    accountKey: Uint8Array,
    code: string,
    userId: string,
    akVersion: number,
    iterations: number = RECOVERY_CODE_ITERATIONS
): Promise<Uint8Array> {
    return sealAccountKey(accountKey, await lockKeyFor(code, userId, iterations), bindingFor(userId, akVersion));
}

/** The account key back from its recovery envelope; a `LockOpenError` for a wrong code. */
export async function openWithRecoveryCode(
    envelope: Uint8Array,
    code: string,
    userId: string,
    akVersion: number,
    iterations: number = RECOVERY_CODE_ITERATIONS
): Promise<Uint8Array> {
    return openAccountKey(envelope, await lockKeyFor(code, userId, iterations), bindingFor(userId, akVersion));
}
