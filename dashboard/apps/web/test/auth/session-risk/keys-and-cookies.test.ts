/**
 * The session risk engine's server crypto: the device key's proof, the
 * stateless challenge, the rotor cookie and the DBSC proof.
 */

import { describe, expect, it, vi } from "vitest";
import { createHmac, generateKeyPairSync, sign } from "node:crypto";

vi.mock("@polaris/config", () => ({
    loadEnv: () => ({
        POLARIS_AUTH_SECRET: "test-secret-test-secret-test-secret",
        POLARIS_SECURE_COOKIES: false
    })
}));
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));

const keys = await import("../../../src/lib/session-risk/keys");
const cookies = await import("../../../src/lib/session-risk/cookies");
const dbsc = await import("../../../src/lib/session-risk/dbsc");

function signWith(secret: Buffer, challenge: string): string {
    return createHmac("sha512", secret)
        .update(keys.proofMessage(challenge), "utf8")
        .digest("base64url");
}

describe("device key proof", () => {
    const challenge = keys.issueChallenge("session-a", "proof");

    it("accepts the key the browser was given", () => {
        const signature = signWith(keys.deviceSecret("user-a", "key-1"), challenge);
        expect(keys.deviceProofValid("user-a", "key-1", challenge, signature)).toBe(true);
    });

    it("refuses another key, another account's key, and a changed challenge", () => {
        const wrongKey = signWith(keys.deviceSecret("user-a", "key-2"), challenge);
        expect(keys.deviceProofValid("user-a", "key-1", challenge, wrongKey)).toBe(false);
        const otherAccount = signWith(keys.deviceSecret("user-b", "key-1"), challenge);
        expect(keys.deviceProofValid("user-a", "key-1", challenge, otherAccount)).toBe(false);
        const signature = signWith(keys.deviceSecret("user-a", "key-1"), challenge);
        expect(keys.deviceProofValid("user-a", "key-1", `${challenge}x`, signature)).toBe(false);
        expect(keys.deviceProofValid("user-a", "key-1", challenge, "not-a-signature")).toBe(false);
    });

    it("derives 256-bit keys, one per account and key id", () => {
        expect(keys.deviceSecret("user-a", "key-1")).toHaveLength(32);
        expect(
            keys.deviceSecret("user-a", "key-1").equals(keys.deviceSecret("user-a", "key-2"))
        ).toBe(false);
    });
});

describe("challenge", () => {
    it("is bound to its session and use, and expires", () => {
        const now = Date.now();
        const challenge = keys.issueChallenge("session-a", "proof", now);
        expect(keys.challengeValid("session-a", "proof", challenge, now)).toBe(true);
        expect(keys.challengeValid("session-b", "proof", challenge, now)).toBe(false);
        expect(keys.challengeValid("session-a", "dbsc", challenge, now)).toBe(false);
        expect(
            keys.challengeValid("session-a", "proof", challenge, now + keys.CHALLENGE_TTL_MS + 1)
        ).toBe(false);
    });
});

describe("rotor cookie", () => {
    it("carries its generation only for the session it was made for", () => {
        const value = cookies.rotorValue("session-a", 7);
        expect(cookies.readRotorValue("session-a", value)).toBe(7);
        expect(cookies.readRotorValue("session-b", value)).toBeNull();
        expect(cookies.readRotorValue("session-a", value.replace(/^7\./, "8."))).toBeNull();
        expect(cookies.readRotorValue("session-a", null)).toBeNull();
    });

    it("reads a DBSC cookie as valid, or as missing when lapsed or not this session's", () => {
        const now = Date.now();
        const value = cookies.dbscValue("session-a", "dbsc-1", now + 60_000);
        expect(cookies.readDbscValue("session-a", "dbsc-1", value, now)).toBe("valid");
        expect(cookies.readDbscValue("session-a", "dbsc-1", value, now + 120_000)).toBe("missing");
        // Another account's cookie on the same browser, after switching accounts.
        expect(cookies.readDbscValue("session-b", "dbsc-1", value, now)).toBe("missing");
        expect(cookies.readDbscValue("session-a", "dbsc-2", value, now)).toBe("missing");
        expect(cookies.readDbscValue("session-a", "dbsc-1", "garbage", now)).toBe("missing");
        expect(cookies.readDbscValue("session-a", "dbsc-1", null, now)).toBe("missing");
    });
});

describe("DBSC proof", () => {
    const pair = generateKeyPairSync("ec", { namedCurve: "P-256" });
    const jwk = pair.publicKey.export({ format: "jwk" });
    const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
    const token = (header: object, payload: object) => {
        const data = `${encode(header)}.${encode(payload)}`;
        const signature = sign("sha256", Buffer.from(data), {
            key: pair.privateKey,
            dsaEncoding: "ieee-p1363"
        });
        return `${data}.${signature.toString("base64url")}`;
    };

    it("verifies a registration against the key it carries, in the header or the payload", () => {
        const fromHeader = dbsc.verifyDbscProof(
            token({ typ: "dbsc+jwt", alg: "ES256", jwk }, { jti: "c1" }),
            null
        );
        expect(fromHeader?.challenge).toBe("c1");
        const fromPayload = dbsc.verifyDbscProof(
            token({ typ: "dbsc+jwt", alg: "ES256" }, { jti: "c2", jwk }),
            null
        );
        expect(fromPayload?.challenge).toBe("c2");
    });

    it("verifies a refresh against the stored key only", () => {
        const stored = dbsc.publicJwk(jwk as never);
        expect(
            dbsc.verifyDbscProof(token({ typ: "dbsc+jwt", alg: "ES256" }, { jti: "c3" }), stored)
                ?.challenge
        ).toBe("c3");
        const other = generateKeyPairSync("ec", { namedCurve: "P-256" }).publicKey.export({
            format: "jwk"
        });
        expect(
            dbsc.verifyDbscProof(
                token({ typ: "dbsc+jwt", alg: "ES256" }, { jti: "c3" }),
                other as never
            )
        ).toBeNull();
    });

    it("refuses the wrong type, an unsigned token and garbage", () => {
        expect(
            dbsc.verifyDbscProof(token({ typ: "JWT", alg: "ES256", jwk }, { jti: "c" }), null)
        ).toBeNull();
        expect(
            dbsc.verifyDbscProof(
                `${encode({ typ: "dbsc+jwt", alg: "none" })}.${encode({ jti: "c" })}.`,
                null
            )
        ).toBeNull();
        expect(dbsc.verifyDbscProof("a.b.c", null)).toBeNull();
        expect(dbsc.verifyDbscProof(null, null)).toBeNull();
    });

    it("reads structured-field strings", () => {
        expect(dbsc.sfString('"abc"')).toBe("abc");
        expect(dbsc.sfString("abc")).toBe("abc");
        expect(dbsc.sfString(null)).toBeNull();
    });
});
