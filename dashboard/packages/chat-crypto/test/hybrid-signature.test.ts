/**
 * Decision 2: account signatures are Ed25519 plus ML-DSA-65 and both must
 * verify, while every record signed before the first rotation (Ed25519 only,
 * under a 32-byte key) keeps verifying.
 */

import { describe, expect, it } from "vitest";
import * as account from "../src/account-key";
import * as handover from "../src/device-handover";
import * as sig from "../src/hybrid-signature";
import * as recovery from "../src/recovery";

const AK = new Uint8Array(32).map((_, index) => index + 3);
const OTHER = new Uint8Array(32).map((_, index) => index + 90);
const MESSAGE = new TextEncoder().encode("a statement the account makes");
const STATEMENT = {
    userId: "0190a1b2-0000-7000-8000-000000000001",
    mode: "strict" as const,
    revision: 4,
    akVersion: 2
};

const flip = (bytes: Uint8Array, at: number) =>
    bytes.map((byte, index) => (index === at ? byte ^ 1 : byte));

describe("hybrid account signatures", () => {
    it("publishes the Ed25519 key then the ML-DSA key, and derives them from the account key alone", async () => {
        const a = await account.accountHybridSignPublicKey(AK);
        const b = await account.accountHybridSignPublicKey(AK);
        const { publicKey: ed } = await account.accountSigningKeyPair(AK);
        expect(a).toHaveLength(account.HYBRID_PUBLIC_BYTES);
        expect(a).toEqual(b);
        expect(a.subarray(0, 32)).toEqual(ed);
        expect(await account.accountHybridSignPublicKey(OTHER)).not.toEqual(a);
    });

    it("signs and verifies under a hybrid key, and the signature carries both halves", async () => {
        const published = await account.accountHybridSignPublicKey(AK);
        const signature = await sig.signAsAccount(AK, MESSAGE, published);
        expect(signature).toHaveLength(sig.HYBRID_SIGNATURE_BYTES);
        expect(await sig.verifyAsAccount(published, MESSAGE, signature)).toBe(true);
    });

    it("refuses a signature whose Ed25519 half is broken, whatever the ML-DSA half says", async () => {
        const published = await account.accountHybridSignPublicKey(AK);
        const signature = await sig.signAsAccount(AK, MESSAGE, published);
        expect(await sig.verifyAsAccount(published, MESSAGE, flip(signature, 5))).toBe(false);
    });

    it("refuses a signature whose ML-DSA half is broken, whatever the Ed25519 half says", async () => {
        const published = await account.accountHybridSignPublicKey(AK);
        const signature = await sig.signAsAccount(AK, MESSAGE, published);
        expect(
            await sig.verifyAsAccount(
                published,
                MESSAGE,
                flip(signature, sig.ED25519_SIGNATURE_BYTES + 100)
            )
        ).toBe(false);
    });

    it("refuses an Ed25519-only signature under a hybrid key (no downgrade)", async () => {
        const published = await account.accountHybridSignPublicKey(AK);
        const edOnly = await sig.signAsAccount(AK, MESSAGE);
        expect(edOnly).toHaveLength(64);
        expect(await sig.verifyAsAccount(published, MESSAGE, edOnly)).toBe(false);
    });

    it("refuses another message, another account and malformed sizes without throwing", async () => {
        const published = await account.accountHybridSignPublicKey(AK);
        const signature = await sig.signAsAccount(AK, MESSAGE, published);
        expect(
            await sig.verifyAsAccount(published, new TextEncoder().encode("another"), signature)
        ).toBe(false);
        expect(
            await sig.verifyAsAccount(
                await account.accountHybridSignPublicKey(OTHER),
                MESSAGE,
                signature
            )
        ).toBe(false);
        expect(await sig.verifyAsAccount(published, MESSAGE, signature.subarray(0, 100))).toBe(
            false
        );
        expect(await sig.verifyAsAccount(new Uint8Array(40), MESSAGE, signature)).toBe(false);
    });

    it("keeps verifying an old Ed25519-only record under the old 32-byte key", async () => {
        const { publicKey } = await account.accountSigningKeyPair(AK);
        const old = await sig.signAsAccount(AK, MESSAGE, publicKey);
        expect(old).toHaveLength(64);
        expect(await sig.verifyAsAccount(publicKey, MESSAGE, old)).toBe(true);
        expect(await sig.verifyAsAccount(publicKey, MESSAGE, flip(old, 0))).toBe(false);
        // A hybrid signature is not accepted where the account still has an Ed25519 key published.
        const published = await account.accountHybridSignPublicKey(AK);
        expect(
            await sig.verifyAsAccount(
                publicKey,
                MESSAGE,
                await sig.signAsAccount(AK, MESSAGE, published)
            )
        ).toBe(false);
    });

    it("signs the device-trust statement in either format, and an old statement still verifies", async () => {
        const legacy = (await account.accountSigningKeyPair(AK)).publicKey;
        const published = await account.accountHybridSignPublicKey(AK);
        const old = await handover.signTrustStatement(AK, STATEMENT);
        const next = await handover.signTrustStatement(AK, STATEMENT, published);
        expect(await handover.verifyTrustStatement(legacy, STATEMENT, old)).toBe(true);
        expect(await handover.verifyTrustStatement(published, STATEMENT, next)).toBe(true);
        expect(
            await handover.verifyTrustStatement(
                published,
                { ...STATEMENT, mode: "convenient" },
                next
            )
        ).toBe(false);
    });

    it("verifies a recovery key's statement under a hybrid account key", async () => {
        const published = await account.accountHybridSignPublicKey(AK);
        const statement = new Uint8Array(1216).fill(7);
        const signature = await sig.signAsAccount(
            AK,
            recovery.recoveryKeyStatement("key-1", "account", statement, 2),
            published
        );
        expect(
            await recovery.verifyRecoveryKey(published, signature, "key-1", "account", statement, 2)
        ).toBe(true);
        expect(
            await recovery.verifyRecoveryKey(published, signature, "key-1", "account", statement, 3)
        ).toBe(false);
    });

    it("lets a derived key stand for either published form, and no other key", async () => {
        const derived = await account.accountPublicKeys(AK);
        const ed = { signPublicKey: derived.signPublicKey, hpkePublicKey: derived.hpkePublicKey };
        const hybrid = account.hybridPublished(derived);
        expect(account.samePublicKeys(derived, ed)).toBe(true);
        expect(account.samePublicKeys(derived, hybrid)).toBe(true);
        expect(account.samePublicKeys(hybrid, derived)).toBe(true);
        const other = await account.accountPublicKeys(OTHER);
        expect(account.samePublicKeys(other, hybrid)).toBe(false);
        expect(
            account.samePublicKeys(
                { ...derived, hybridSignPublicKey: flip(derived.hybridSignPublicKey!, 40) },
                hybrid
            )
        ).toBe(false);
    });
});
