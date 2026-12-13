/**
 * The browser-safe SPAKE2 port against the desktop's own known answers
 * (clients/desktop/test/main/adb-pairing.test.ts, computed by an independent
 * transcription over the reference ed25519 implementation). The same inputs
 * must give the same bytes, or the two would not be the same exchange.
 */

import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { Spake2, Spake2Error, passwordScalar } from "../src/spake2";

const CLIENT_NAME = new TextEncoder().encode("adb pair client\0");
const SERVER_NAME = new TextEncoder().encode("adb pair server\0");
const KEYING = Uint8Array.from({ length: 64 }, (_, index) => index);
const PASSWORD = new Uint8Array([...new TextEncoder().encode("123456"), ...KEYING]);
const ALICE_RANDOM = new Uint8Array(createHash("sha512").update("alice").digest());
const BOB_RANDOM = new Uint8Array(createHash("sha512").update("bob").digest());

const VECTORS = {
    alice: "ba2893bc172e95f246fdb91eb8d30efdb5ba61e906557220cc8e98ea198b03c5",
    bob: "afbd8e5c381d1d71058a72928150e17f2fb4a1cefbe57e8d1a7cb85fdc4fd355",
    key: "4c170897ef29d6ea6eba4d7eecbaeb352ced49b8c7ab3a2e16e8b28ffe55829244fe81fc94e8ef9c8699edeb679c66cd5dd2ef2a148fe5ab479467e3c9c93390",
    bobWrong: "7e5f8d8e33cfbe34d5afd8bf2852aef02dccc4d9ec030331af603b3483c491d8",
    aliceVsWrong:
        "f41641c25178dcaabf6f864dde46e960adf155e607eb0169a9d7364b70cf0caece233d8a6b518746003c07845a6353c9914f3ab4d7d8a60ffa9d61183f9b83f0"
};

const hex = (bytes: Uint8Array) => Buffer.from(bytes).toString("hex");

describe("SPAKE2 port", () => {
    it("matches the desktop's reference messages and key for both roles", () => {
        const alice = new Spake2("alice", CLIENT_NAME, SERVER_NAME, PASSWORD, ALICE_RANDOM);
        const bob = new Spake2("bob", SERVER_NAME, CLIENT_NAME, PASSWORD, BOB_RANDOM);
        expect(hex(alice.message)).toBe(VECTORS.alice);
        expect(hex(bob.message)).toBe(VECTORS.bob);
        expect(hex(alice.finish(bob.message))).toBe(VECTORS.key);
        expect(hex(bob.finish(alice.message))).toBe(VECTORS.key);
    });

    it("gives a different key when the passwords differ", () => {
        const wrong = new Uint8Array([...new TextEncoder().encode("654321"), ...KEYING]);
        const bob = new Spake2("bob", SERVER_NAME, CLIENT_NAME, wrong, BOB_RANDOM);
        expect(hex(bob.message)).toBe(VECTORS.bobWrong);
        const alice = new Spake2("alice", CLIENT_NAME, SERVER_NAME, PASSWORD, ALICE_RANDOM);
        expect(hex(alice.finish(bob.message))).toBe(VECTORS.aliceVsWrong);
    });

    it("keeps the password scalar a multiple of eight", () => {
        for (const text of ["", "0", "123456789", "polaris"]) {
            const { scalar } = passwordScalar(new TextEncoder().encode(text));
            expect(scalar % 8n).toBe(0n);
            expect(scalar < 8n * 2n ** 253n).toBe(true);
        }
    });

    it("refuses a short message, a non-point and a second finish", () => {
        const alice = () => new Spake2("alice", CLIENT_NAME, SERVER_NAME, PASSWORD, ALICE_RANDOM);
        expect(() => alice().finish(new Uint8Array(31))).toThrow(Spake2Error);
        // y = 2 has no x on edwards25519.
        const offCurve = new Uint8Array(32);
        offCurve[0] = 2;
        expect(() => alice().finish(offCurve)).toThrow(/not a point/);
        const once = alice();
        once.finish(Buffer.from(VECTORS.bob, "hex"));
        expect(() => once.finish(Buffer.from(VECTORS.bob, "hex"))).toThrow(/already finished/);
        expect(
            () => new Spake2("alice", CLIENT_NAME, SERVER_NAME, PASSWORD, new Uint8Array(63))
        ).toThrow(/64 random/);
    });

    it("draws fresh randomness when none is given", () => {
        const first = new Spake2("alice", CLIENT_NAME, SERVER_NAME, PASSWORD);
        const second = new Spake2("alice", CLIENT_NAME, SERVER_NAME, PASSWORD);
        expect(hex(first.message)).not.toBe(hex(second.message));
    });
});
