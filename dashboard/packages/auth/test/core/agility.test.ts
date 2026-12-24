/**
 * Moving to a newer scheme without stranding anything already issued: with a
 * newer scheme placed first, new writes use it, everything written before still
 * verifies and is flagged `outdated` so it can be rewritten on its next use, and
 * the defaults keep writing the legacy form byte for byte.
 *
 * The "newer" schemes here are test doubles shaped like a real successor (a
 * `$<id>$` marker, a tag with neither `.` nor `!`), not a recommendation.
 */

import { describe, expect, it } from "vitest";
import * as cipher from "../../src/core/cipher.js";
import * as cookies from "../../src/core/cookies.js";
import * as password from "../../src/core/password.js";
import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import { readTrustDeviceValue, trustDeviceValue } from "../../src/core/tokens.js";
import {
    HMAC_SHA256_BASE64,
    HMAC_SHA256_BASE64URL,
    verifyMac,
    type MacScheme
} from "../../src/core/signing.js";

const SECRET = "fixture-secret-not-a-real-instance-secret-0001";

const NEXT_MAC: MacScheme = {
    id: "test-hmac-sha512",
    owns: (tag) => tag.startsWith("v2~"),
    sign: (value, secret) => `v2~${createHmac("sha512", secret).update(value).digest("base64url")}`,
    verify: (value, tag, secret) => {
        const expected = Buffer.from(NEXT_MAC.sign(value, secret));
        const given = Buffer.from(tag);
        return given.length === expected.length && timingSafeEqual(given, expected);
    }
};

const NEXT_PASSWORD: password.PasswordScheme = {
    id: "test-sha256",
    owns: (hash) => hash.startsWith("$test-sha256$"),
    hash: async (plain) => `$test-sha256$${createHash("sha256").update(plain).digest("hex")}`,
    verify: async (hash, plain) => hash === (await NEXT_PASSWORD.hash(plain))
};

const NEXT_SEAL: cipher.SealScheme = {
    id: "test-reversed",
    owns: (sealed) => sealed.startsWith("$test-reversed$"),
    seal: (_secret, plaintext) =>
        `$test-reversed$${cipher.XCHACHA20POLY1305_HEX.seal(_secret, [...plaintext].reverse().join(""))}`,
    open: (secret, sealed) =>
        [...cipher.XCHACHA20POLY1305_HEX.open(secret, sealed.slice("$test-reversed$".length))]
            .reverse()
            .join("")
};

describe("signed cookies", () => {
    const schemes = [NEXT_MAC, HMAC_SHA256_BASE64];
    const read = (wire: string, accepted: readonly MacScheme[]) =>
        cookies.readSignedCookie(
            cookies.readRequestCookies(`polaris.session_token=${wire}`),
            "polaris.session_token",
            SECRET,
            accepted
        );

    it("writes the legacy form by default", () => {
        expect(cookies.COOKIE_MAC_SCHEMES).toEqual([HMAC_SHA256_BASE64]);
        expect(decodeURIComponent(cookies.signCookieValue("token", SECRET))).toMatch(
            /^token\.[A-Za-z0-9+/]{43}=$/
        );
    });

    it("accepts a legacy cookie under a newer scheme and asks for it to be issued again", () => {
        expect(read(cookies.signCookieValue("token", SECRET), schemes)).toEqual({
            status: "valid",
            value: "token",
            outdated: true
        });
    });

    it("reads its own cookies as current", () => {
        const wire = cookies.signCookieValue("token", SECRET, NEXT_MAC);
        expect(read(wire, schemes)).toEqual({ status: "valid", value: "token", outdated: false });
        expect(cookies.serializeSignedCookie("polaris.x", "token", SECRET, {}, NEXT_MAC)).toBe(
            `polaris.x=${wire}`
        );
    });

    it("refuses a tampered tag in either scheme", () => {
        const tampered = cookies.signCookieValue("token", SECRET, NEXT_MAC).replace("v2~", "v2~A");
        expect(read(tampered, schemes)).toEqual({ status: "invalid" });
        expect(read(cookies.signCookieValue("token", "another secret"), schemes)).toEqual({
            status: "invalid"
        });
    });

    it("treats a newer tag as no cookie where only the legacy scheme is known, as before", () => {
        expect(
            read(cookies.signCookieValue("token", SECRET, NEXT_MAC), [HMAC_SHA256_BASE64])
        ).toEqual({ status: "absent" });
    });

    it("never flags a tag no scheme owns as outdated", () => {
        expect(verifyMac(schemes, "token", "unowned", SECRET)).toEqual({
            valid: false,
            outdated: false
        });
    });
});

describe("trust-device values", () => {
    const schemes = [NEXT_MAC, HMAC_SHA256_BASE64URL];

    it("keeps a remembered device under a newer scheme, flagged for rewriting", () => {
        const legacy = trustDeviceValue(SECRET, "u1", "trust-device-id");
        expect(readTrustDeviceValue(SECRET, "u1", legacy, schemes)).toEqual({
            trustId: "trust-device-id",
            outdated: true
        });
        const next = trustDeviceValue(SECRET, "u1", "trust-device-id", schemes);
        expect(readTrustDeviceValue(SECRET, "u1", next, schemes)).toEqual({
            trustId: "trust-device-id",
            outdated: false
        });
        expect(readTrustDeviceValue(SECRET, "u2", next, schemes)).toBeNull();
    });
});

describe("password hashes", () => {
    const schemes = [NEXT_PASSWORD, password.SCRYPT_LEGACY];

    it("hashes in the legacy form by default", async () => {
        expect(await password.hashPassword("Fixture-Password-123")).toMatch(
            /^[0-9a-f]{32}:[0-9a-f]{128}$/
        );
    });

    it("opens a legacy hash under a newer scheme and asks for a fresh hash", async () => {
        const legacy = await password.hashPassword("Fixture-Password-123");
        expect(await password.checkPassword(legacy, "Fixture-Password-123", schemes)).toEqual({
            valid: true,
            outdated: true
        });
        expect(await password.checkPassword(legacy, "wrong", schemes)).toEqual({
            valid: false,
            outdated: false
        });
    });

    it("writes and opens its own hashes as current", async () => {
        const next = await password.hashPassword("Fixture-Password-123", schemes);
        expect(next.startsWith("$test-sha256$")).toBe(true);
        expect(await password.checkPassword(next, "Fixture-Password-123", schemes)).toEqual({
            valid: true,
            outdated: false
        });
    });

    it("refuses a marked hash no known scheme owns rather than reading it as legacy", async () => {
        const next = await password.hashPassword("Fixture-Password-123", schemes);
        await expect(password.checkPassword(next, "Fixture-Password-123")).rejects.toThrow(
            "Invalid password hash"
        );
    });
});

describe("sealed values", () => {
    const schemes = [NEXT_SEAL, cipher.XCHACHA20POLY1305_HEX];

    it("seals in the legacy form by default", () => {
        expect(cipher.seal(SECRET, "JBSWY3DPEHPK3PXP")).toMatch(/^[0-9a-f]{112}$/);
    });

    it("opens a legacy value under a newer scheme and asks for it to be sealed again", () => {
        const legacy = cipher.seal(SECRET, "JBSWY3DPEHPK3PXP");
        expect(cipher.openSealed(SECRET, legacy, schemes)).toEqual({
            plaintext: "JBSWY3DPEHPK3PXP",
            outdated: true
        });
    });

    it("opens its own values as current, and a legacy-only reader refuses them", () => {
        const next = cipher.seal(SECRET, "JBSWY3DPEHPK3PXP", schemes);
        expect(cipher.openSealed(SECRET, next, schemes)).toEqual({
            plaintext: "JBSWY3DPEHPK3PXP",
            outdated: false
        });
        expect(() => cipher.unseal(SECRET, next)).toThrow("Unrecognized sealed value");
    });

    it("refuses a wrong secret in every scheme", () => {
        expect(() =>
            cipher.openSealed("another secret", cipher.seal(SECRET, "x", schemes), schemes)
        ).toThrow();
        expect(() =>
            cipher.openSealed("another secret", cipher.seal(SECRET, "x"), schemes)
        ).toThrow();
    });
});
