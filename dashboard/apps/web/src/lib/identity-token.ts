/**
 * Signed identity tokens: what one says, and whether whoever it names signed it.
 * Used for a CI job that shows who it is instead of a stored key.
 *
 * Nothing here decides who may do what. A caller checks the issuer and the
 * audience itself, against its own expectations and never against the token's.
 */

import { createPublicKey, createVerify, type JsonWebKey } from "node:crypto";

export interface IdentityToken {
    readonly keyId: string;
    readonly claims: Readonly<Record<string, unknown>>;
    /** What the signature covers, and the signature. */
    readonly signed: string;
    readonly signature: Buffer;
}

/** A clock a minute off is still taken. */
const SKEW_SECONDS = 60;

function part(segment: string): Record<string, unknown> | null {
    const value: unknown = JSON.parse(Buffer.from(segment, "base64url").toString("utf8"));
    return value && typeof value === "object" && !Array.isArray(value)
        ? (value as Record<string, unknown>)
        : null;
}

/** What a token says, unverified. Null when it is not one, or is not signed with RS256. */
export function readIdentityToken(token: string): IdentityToken | null {
    const [head, body, signature, ...rest] = token.split(".");
    if (!head || !body || !signature || rest.length > 0) return null;
    try {
        const header = part(head);
        const claims = part(body);
        // Only RS256. Accepting whatever the token names is how `alg: none` and
        // HMAC-with-the-public-key confusions get in.
        if (!claims || header?.alg !== "RS256" || typeof header.kid !== "string" || !header.kid)
            return null;
        return {
            keyId: header.kid,
            claims,
            signed: `${head}.${body}`,
            signature: Buffer.from(signature, "base64url")
        };
    } catch {
        return null;
    }
}

export function isFor(token: IdentityToken, audience: string): boolean {
    const { aud } = token.claims;
    return Array.isArray(aud) ? aud.includes(audience) : aud === audience;
}

/** Whether it is valid now. One that never says when it ends is refused. */
export function isCurrent(token: IdentityToken, now = Date.now()): boolean {
    const seconds = Math.floor(now / 1000);
    const { exp, nbf } = token.claims;
    if (typeof exp !== "number" || exp <= seconds) return false;
    return typeof nbf !== "number" || nbf <= seconds + SKEW_SECONDS;
}

export function keyNamed(keys: readonly JsonWebKey[], id: string): JsonWebKey | undefined {
    return keys.find((key) => key.kid === id);
}

export function isSignedBy(token: IdentityToken, key: JsonWebKey): boolean {
    try {
        return createVerify("RSA-SHA256")
            .update(token.signed)
            .verify(createPublicKey({ key, format: "jwk" }), token.signature);
    } catch {
        return false;
    }
}
