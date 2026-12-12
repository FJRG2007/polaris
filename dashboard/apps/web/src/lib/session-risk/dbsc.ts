/**
 * Device Bound Session Credentials (W3C WebAppSec DBSC draft), where the
 * browser offers them: Chrome on Windows and macOS with a hardware key store,
 * and Edge. Every other browser ignores the header, which is the feature
 * detection - a session is only treated as bound once its browser has actually
 * registered.
 *
 * The flow, as the draft states it:
 *
 * 1. A response carries `Secure-Session-Registration: (ES256 RS256);path=...;challenge=...`.
 * 2. The browser makes a key (TPM, Secure Enclave) and POSTs a `dbsc+jwt` signed
 *    with it to that path in `Secure-Session-Response`, the public key in `jwk`
 *    and the challenge in `jti`. We answer with the session instructions and
 *    the first short-lived bound cookie.
 * 3. Whenever that cookie is missing, the browser holds the request, POSTs a new
 *    proof to the refresh URL with `Sec-Secure-Session-Id`, and we set a new
 *    cookie. A refresh with no proof gets 403 and a `Secure-Session-Challenge`.
 *
 * ES256 and RS256 are the draft's only algorithms, so this is the one place the
 * engine accepts a signature scheme it did not choose.
 *
 * Server-only.
 */

import { z } from "zod";
import { createPublicKey, verify, type JsonWebKey } from "node:crypto";

export const DBSC_REGISTER_PATH = "/api/session/dbsc/register";
export const DBSC_REFRESH_PATH = "/api/session/dbsc/refresh";

/** The challenge's use, for `issueChallenge`. */
export const DBSC_CHALLENGE_USE = "dbsc";

/** The registration header for one challenge. */
export function registrationHeader(challenge: string): string {
    return `(ES256 RS256);path="${DBSC_REGISTER_PATH}";challenge="${challenge}"`;
}

/** The fresh-challenge header for a refresh. */
export function challengeHeader(challenge: string, dbscId: string): string {
    return `"${challenge}";id="${dbscId}"`;
}

/** A structured-field string as the browser sends it: unquoted. */
export function sfString(value: string | null): string | null {
    const said = value?.trim();
    if (!said) return null;
    const match = /^"([^"\\]*)"/.exec(said);
    return match ? (match[1] ?? null) : said;
}

const jwkSchema = z
    .object({
        kty: z.enum(["EC", "RSA"]),
        crv: z.string().max(16).optional(),
        x: z.string().max(200).optional(),
        y: z.string().max(200).optional(),
        n: z.string().max(1200).optional(),
        e: z.string().max(16).optional()
    })
    .passthrough();

const headerSchema = z.object({
    typ: z.literal("dbsc+jwt"),
    alg: z.enum(["ES256", "RS256"]),
    jwk: jwkSchema.optional()
});

const payloadSchema = z.object({
    jti: z.string().min(1).max(400),
    jwk: jwkSchema.optional()
});

export type DbscJwk = z.infer<typeof jwkSchema>;

export interface DbscProof {
    readonly alg: "ES256" | "RS256";
    readonly challenge: string;
    /** On registration only. */
    readonly jwk: DbscJwk | null;
}

function decodePart(part: string): unknown {
    try {
        return JSON.parse(Buffer.from(part, "base64url").toString("utf8"));
    } catch {
        return null;
    }
}

/**
 * Read and verify a DBSC proof. With `key`, the signature is checked against
 * the key the session registered (a refresh); without it, against the key the
 * proof itself carries (a registration). Null for anything that does not check
 * out.
 *
 * The draft's own example places `jwk` in the payload where its text says the
 * header, so both are read, the header first.
 */
export function verifyDbscProof(token: string | null, key: DbscJwk | null): DbscProof | null {
    if (!token || token.length > 8192) return null;
    const parts = token.split(".");
    if (parts.length !== 3) return null;
    const [rawHeader, rawPayload, rawSignature] = parts as [string, string, string];
    const header = headerSchema.safeParse(decodePart(rawHeader));
    const payload = payloadSchema.safeParse(decodePart(rawPayload));
    if (!header.success || !payload.success) return null;
    const carried = header.data.jwk ?? payload.data.jwk ?? null;
    const jwk = key ?? carried;
    if (!jwk) return null;
    if (header.data.alg === "ES256" && (jwk.kty !== "EC" || jwk.crv !== "P-256")) return null;
    if (header.data.alg === "RS256" && jwk.kty !== "RSA") return null;
    try {
        const publicKey = createPublicKey({ key: jwk as JsonWebKey, format: "jwk" });
        const data = Buffer.from(`${rawHeader}.${rawPayload}`, "utf8");
        const signature = Buffer.from(rawSignature, "base64url");
        const valid =
            header.data.alg === "ES256"
                ? verify("sha256", data, { key: publicKey, dsaEncoding: "ieee-p1363" }, signature)
                : verify("sha256", data, publicKey, signature);
        if (!valid) return null;
    } catch {
        return null;
    }
    return { alg: header.data.alg, challenge: payload.data.jti, jwk: key ? null : carried };
}

/** The session instructions answered to a registration. */
export function sessionInstructions(dbscId: string, cookieName: string, attributes: string) {
    return {
        session_identifier: dbscId,
        refresh_url: DBSC_REFRESH_PATH,
        scope: { include_site: false, scope_specification: [] },
        credentials: [{ type: "cookie", name: cookieName, attributes }]
    };
}

/** Only the public parts of a key are ever stored. */
export function publicJwk(jwk: DbscJwk): DbscJwk {
    return jwk.kty === "EC"
        ? { kty: "EC", crv: jwk.crv, x: jwk.x, y: jwk.y }
        : { kty: "RSA", n: jwk.n, e: jwk.e };
}

export function parseStoredJwk(value: unknown): DbscJwk | null {
    const parsed = jwkSchema.safeParse(value);
    return parsed.success ? parsed.data : null;
}
