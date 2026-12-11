/**
 * Message authentication for what Polaris hands a browser and later takes back:
 * signed cookies and the trust-device token.
 *
 * Each scheme is a `MacScheme` that can tell its own tags apart from every other
 * scheme's (`owns`). Verification walks the schemes it is given, so a newer one
 * can be added for new writes while every tag already sitting in a browser keeps
 * verifying under the scheme that wrote it. A scheme's tag never contains a `.`
 * or a `!`: a signed cookie is `value.tag` split at its last dot, and a
 * trust-device value is `tag!id` split at its first `!`.
 */

import { createHmac, timingSafeEqual } from "node:crypto";

export interface MacScheme {
    /** Stable name, recorded in the migration ledger; never reused. */
    readonly id: string;
    /** Whether `tag` is written in this scheme. */
    owns(tag: string): boolean;
    sign(value: string, secret: string): string;
    verify(value: string, tag: string, secret: string): boolean;
}

function hmac(value: string, secret: string): Buffer {
    return createHmac("sha256", Buffer.from(secret, "utf8")).update(value, "utf8").digest();
}

/** Decodes standard base64 exactly as a browser's `atob` does, or null. */
function atobBytes(text: string): Buffer | null {
    try {
        return Buffer.from(atob(text), "latin1");
    } catch {
        return null;
    }
}

/**
 * HMAC-SHA256 over the UTF-8 value, keyed by the UTF-8 secret, as 44 characters
 * of padded base64. Every signed cookie an installed Polaris has ever set.
 *
 * Decoding goes through `atob`, so a tag is accepted exactly when it always was:
 * the two bits the last character carries beyond the 256 are ignored, the way
 * they always have been.
 */
export const HMAC_SHA256_BASE64: MacScheme = {
    id: "hmac-sha256-base64",
    owns: (tag) => tag.length === 44 && tag.endsWith("="),
    sign: (value, secret) => hmac(value, secret).toString("base64"),
    verify: (value, tag, secret) => {
        const given = atobBytes(tag);
        if (!given || given.length !== 32) return false;
        return timingSafeEqual(given, hmac(value, secret));
    }
};

/**
 * HMAC-SHA256 as unpadded base64url: the token half of the trust-device cookie,
 * over `${userId}!${trustId}`.
 */
export const HMAC_SHA256_BASE64URL: MacScheme = {
    id: "hmac-sha256-base64url",
    owns: (tag) => /^[A-Za-z0-9_-]{43}$/.test(tag),
    sign: (value, secret) => hmac(value, secret).toString("base64url"),
    verify: (value, tag, secret) => {
        const expected = Buffer.from(hmac(value, secret).toString("base64url"), "utf8");
        const given = Buffer.from(tag, "utf8");
        return given.length === expected.length && timingSafeEqual(given, expected);
    }
};

/** What a verification found: the scheme that owned the tag, or none. */
export interface MacCheck {
    readonly valid: boolean;
    /** True when the tag verified under a scheme other than the current one:
     *  the caller should issue it again under `schemes[0]`. */
    readonly outdated: boolean;
}

/**
 * Verify `tag` under whichever of `schemes` owns it. `schemes[0]` is the one new
 * tags are written in; the rest are still accepted.
 */
export function verifyMac(
    schemes: readonly MacScheme[],
    value: string,
    tag: string,
    secret: string
): MacCheck {
    const scheme = schemes.find((candidate) => candidate.owns(tag));
    if (!scheme) return { valid: false, outdated: false };
    const valid = scheme.verify(value, tag, secret);
    return { valid, outdated: valid && scheme !== schemes[0] };
}
