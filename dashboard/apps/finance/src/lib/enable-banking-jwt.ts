/**
 * The token every Enable Banking call carries: a JWT signed with the
 * application's private key (RS256), the application id as `kid`, valid for
 * an hour (the API refuses more than a day).
 *
 * Server-only.
 */

import { createPrivateKey, createSign, type KeyObject } from "node:crypto";

const LIFETIME_SECONDS = 3600;

const base64url = (value: string | Buffer) => Buffer.from(value).toString("base64url");

/** The private key, or null when the text is not an RSA private key. */
export function readPrivateKey(pem: string): KeyObject | null {
    try {
        const key = createPrivateKey(pem.trim());
        return key.asymmetricKeyType === "rsa" ? key : null;
    } catch {
        return null;
    }
}

export function enableBankingJwt(applicationId: string, privateKey: KeyObject, now = new Date()): string {
    const iat = Math.floor(now.getTime() / 1000);
    const header = base64url(JSON.stringify({ typ: "JWT", alg: "RS256", kid: applicationId }));
    const payload = base64url(JSON.stringify({ iss: "enablebanking.com", aud: "api.enablebanking.com", iat, exp: iat + LIFETIME_SECONDS }));
    const signature = createSign("RSA-SHA256").update(`${header}.${payload}`).sign(privateKey);
    return `${header}.${payload}.${base64url(signature)}`;
}
