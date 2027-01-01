/**
 * Time-based one-time codes (RFC 6238 over HMAC-SHA-1), with the parameters
 * every authenticator armed here was set up with: 6 digits, 30 seconds, one
 * step of leeway either side. Changing any of them locks people out.
 */

import { createHash, createHmac, timingSafeEqual } from "node:crypto";

export const TOTP_PERIOD = 30;
export const TOTP_DIGITS = 6;
export const TOTP_WINDOW = 1;

const BASE32 = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
/** Marks a stored secret imported as base32 rather than generated here. */
const BASE32_PREFIX = "base32:";

export function base32Encode(bytes: Uint8Array): string {
    let bits = 0;
    let held = 0;
    let out = "";
    for (const byte of bytes) {
        held = ((held << 8) | byte) & 0xfff;
        bits += 8;
        while (bits >= 5) {
            bits -= 5;
            out += BASE32[(held >> bits) & 31];
        }
    }
    if (bits > 0) out += BASE32[(held << (5 - bits)) & 31];
    return out;
}

function base32Decode(text: string): Buffer {
    let bits = 0;
    let held = 0;
    const out: number[] = [];
    for (const char of text) {
        if (char === "=") break;
        const value = BASE32.indexOf(char);
        if (value < 0) throw new Error("Invalid base32 character");
        held = ((held << 5) | value) & 0xfff;
        bits += 5;
        if (bits >= 8) {
            bits -= 8;
            out.push((held >> bits) & 0xff);
        }
    }
    return Buffer.from(out);
}

/** The HMAC key a stored (opened) authenticator secret stands for. */
export function totpKey(secret: string): Buffer {
    return secret.startsWith(BASE32_PREFIX)
        ? base32Decode(secret.slice(BASE32_PREFIX.length).toUpperCase())
        : Buffer.from(secret, "utf8");
}

export function hotp(key: Buffer, counter: number): string {
    const message = Buffer.alloc(8);
    message.writeBigUInt64BE(BigInt(counter));
    const digest = createHmac("sha1", key).update(message).digest();
    const offset = digest[digest.length - 1]! & 0x0f;
    const binary = digest.readUInt32BE(offset) & 0x7fffffff;
    return (binary % 10 ** TOTP_DIGITS).toString().padStart(TOTP_DIGITS, "0");
}

const digestOf = (value: string) => createHash("sha256").update(value, "utf8").digest();

/** Equality that takes the same time wherever, and whether, the two differ. */
export function sameSecret(a: string, b: string): boolean {
    return timingSafeEqual(digestOf(a), digestOf(b));
}

/** Every step of the window is computed and compared, matched or not. */
export function verifyTotp(secret: string, code: string, now = Date.now()): boolean {
    const key = totpKey(secret);
    const step = Math.floor(now / (TOTP_PERIOD * 1000));
    let matched = false;
    for (let offset = -TOTP_WINDOW; offset <= TOTP_WINDOW; offset += 1) {
        if (step + offset < 0) continue;
        matched = sameSecret(code, hotp(key, step + offset)) || matched;
    }
    return matched;
}

/** The address an authenticator app reads from the enrollment QR code. */
export function totpUri(secret: string, issuer: string, account: string): string {
    const params = new URLSearchParams({
        secret: base32Encode(totpKey(secret)),
        issuer,
        digits: String(TOTP_DIGITS),
        period: String(TOTP_PERIOD)
    });
    const label = `${encodeURIComponent(issuer)}:${encodeURIComponent(account)}`;
    return `otpauth://totp/${label}?${params.toString()}`;
}
