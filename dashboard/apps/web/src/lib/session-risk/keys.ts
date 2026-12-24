/**
 * The keys the session risk engine signs and hashes with.
 *
 * None is a new secret: each is derived with HKDF-SHA-512 from the auth secret
 * every install already has, under its own label, so an existing deployment
 * gets them with no new setting and nothing to store, and no key can stand in
 * for another. Everything is 256-bit keys and SHA-512 MACs, which keeps its
 * margin against a quantum adversary (Grover halves a key's strength; 256 bits
 * leave 128).
 *
 * Server-only.
 */

import { loadEnv } from "@polaris/config";
import { createHmac, hkdfSync, randomBytes, timingSafeEqual } from "node:crypto";

export type RiskKeyPurpose =
    | "rotor"
    | "fingerprint"
    | "device-key"
    | "challenge"
    | "dbsc-cookie"
    | "extension"
    | "analytics-visitor";

const SALT = "polaris/session-risk/v1";
const cache = new Map<string, Buffer>();

/** The 256-bit key for one purpose. */
export function riskKey(purpose: RiskKeyPurpose): Buffer {
    const secret = loadEnv().POLARIS_AUTH_SECRET;
    const id = `${purpose}\u0000${secret}`;
    let key = cache.get(id);
    if (!key) {
        key = Buffer.from(hkdfSync("sha512", secret, SALT, `polaris:session-risk:${purpose}`, 32));
        cache.set(id, key);
    }
    return key;
}

/** HMAC-SHA-512 under one purpose's key, base64url. */
export function riskMac(purpose: RiskKeyPurpose, value: string): string {
    return createHmac("sha512", riskKey(purpose)).update(value, "utf8").digest("base64url");
}

/** Constant-time check of a `riskMac`. */
export function riskMacValid(purpose: RiskKeyPurpose, value: string, mac: string): boolean {
    const expected = Buffer.from(riskMac(purpose, value), "utf8");
    const given = Buffer.from(mac, "utf8");
    return given.length === expected.length && timingSafeEqual(given, expected);
}

/** Constant-time equality of two strings. */
export function sameText(a: string, b: string): boolean {
    const left = Buffer.from(a, "utf8");
    const right = Buffer.from(b, "utf8");
    return left.length === right.length && timingSafeEqual(left, right);
}

/** A keyed hash short enough to store per fingerprint part. */
export function keyedHash(purpose: RiskKeyPurpose, value: string): string {
    return riskMac(purpose, value).slice(0, 43);
}

/**
 * The secret behind one browser's device key for one account: HKDF-SHA-512 of
 * the device-key purpose key, so the server can check a proof without storing
 * any key, and a key id is useless to anybody who is not this server.
 */
export function deviceSecret(userId: string, keyId: string): Buffer {
    return Buffer.from(
        hkdfSync("sha512", riskKey("device-key"), keyId, `polaris:device-key:${userId}`, 32)
    );
}

/** What the browser signs to prove it holds the key. */
export function proofMessage(challenge: string): string {
    return `polaris-session-proof\u0000${challenge}`;
}

/** Whether `signature` (base64url) is the device key's HMAC-SHA-512 over the challenge. */
export function deviceProofValid(
    userId: string,
    keyId: string,
    challenge: string,
    signature: string
): boolean {
    const expected = createHmac("sha512", deviceSecret(userId, keyId))
        .update(proofMessage(challenge), "utf8")
        .digest();
    let given: Buffer;
    try {
        given = Buffer.from(signature, "base64url");
    } catch {
        return false;
    }
    return given.length === expected.length && timingSafeEqual(given, expected);
}

/** A new random id: 32 bytes, base64url. */
export function newRiskId(): string {
    return randomBytes(32).toString("base64url");
}

/** How long a challenge may be answered. */
export const CHALLENGE_TTL_MS = 5 * 60_000;

/**
 * A challenge bound to one session and one use, and checkable with nothing
 * stored: `<expiry>.<nonce>.<mac>`.
 */
export function issueChallenge(sessionId: string, use: string, now = Date.now()): string {
    const body = `${now + CHALLENGE_TTL_MS}.${randomBytes(18).toString("base64url")}`;
    return `${body}.${riskMac("challenge", `${use}\u0000${sessionId}\u0000${body}`)}`;
}

/** Whether a challenge was issued here, for this session and use, and is still live. */
export function challengeValid(
    sessionId: string,
    use: string,
    challenge: string,
    now = Date.now()
): boolean {
    const parts = challenge.split(".");
    if (parts.length !== 3) return false;
    const [expiry, nonce, mac] = parts as [string, string, string];
    const until = Number(expiry);
    if (!Number.isSafeInteger(until) || until < now || until > now + CHALLENGE_TTL_MS) return false;
    return riskMacValid("challenge", `${use}\u0000${sessionId}\u0000${expiry}.${nonce}`, mac);
}
