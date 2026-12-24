/**
 * The short records that back a second factor, in the forms already stored:
 *
 * - The challenge a password sign-in leaves when a second factor is owed: a
 *   `Verification` row `2fa-<20>` holding the user id, its attempt counter
 *   `2fa-attempts-2fa-<20>`, and the id in the signed `polaris.two_factor`
 *   cookie for ten minutes.
 * - A remembered device: a `Verification` row `trust-device-<32>` holding the
 *   user id for thirty days, and the signed `polaris.trust_device` cookie
 *   `<mac>!trust-device-<32>`, where the mac binds the id to the user.
 * - A sent code: stored as `<hash>:<attempts>` under `2fa-otp-<key>`, the hash
 *   being SHA-256 of the code as unpadded base64url.
 */

import { createHash } from "node:crypto";
import { randomString, URL_SAFE } from "./random.js";
import { HMAC_SHA256_BASE64URL, verifyMac, type MacScheme } from "./signing.js";

export const TWO_FACTOR_COOKIE = "two_factor";
export const TWO_FACTOR_COOKIE_MAX_AGE = 600;
export const TRUST_DEVICE_COOKIE = "trust_device";
export const TRUST_DEVICE_MAX_AGE = 2_592_000;

/** Schemes a trust-device mac is accepted in; the first is the one written. */
export const TRUST_DEVICE_MAC_SCHEMES: readonly MacScheme[] = [HMAC_SHA256_BASE64URL];

export function newTwoFactorChallengeId(): string {
    return `2fa-${randomString(20, URL_SAFE)}`;
}

export function newTrustDeviceId(): string {
    return `trust-device-${randomString(32, URL_SAFE)}`;
}

/** What goes inside the signed trust-device cookie for `userId` and `trustId`. */
export function trustDeviceValue(
    secret: string,
    userId: string,
    trustId: string,
    schemes: readonly MacScheme[] = TRUST_DEVICE_MAC_SCHEMES
): string {
    const scheme = schemes[0] as MacScheme;
    return `${scheme.sign(`${userId}!${trustId}`, secret)}!${trustId}`;
}

/**
 * The remembered-device id a trust-device cookie value names, when its mac
 * binds it to `userId`; null for anything else. `outdated` asks for the cookie
 * to be written again under the current scheme.
 */
export function readTrustDeviceValue(
    secret: string,
    userId: string,
    value: string,
    schemes: readonly MacScheme[] = TRUST_DEVICE_MAC_SCHEMES
): { readonly trustId: string; readonly outdated: boolean } | null {
    const [mac, trustId] = value.split("!");
    if (!mac || !trustId) return null;
    const check = verifyMac(schemes, `${userId}!${trustId}`, mac, secret);
    return check.valid ? { trustId, outdated: check.outdated } : null;
}

/** How a sent one-time code is stored: SHA-256, unpadded base64url. */
export function hashOneTimeCode(code: string): string {
    return createHash("sha256").update(code, "utf8").digest("base64url");
}
