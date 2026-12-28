/**
 * Ed25519 for every browser Polaris runs in. WebCrypto has had it since Chrome
 * 137 and Safari 17; an Android System WebView or a browser older than that
 * answers `NotSupportedError`, and without it no key in the log verifies, so a
 * sealed conversation never reaches that device. There, and only there, the
 * signature is made and checked by `@noble/curves`.
 *
 * The software private key is held in this module, never on the handle. It
 * comes from a seed the page already derives from bytes it holds (the account
 * or Drive key), so no secret is exposed that was not already in memory.
 */

import { owned } from "./bytes";
import { ed25519 } from "@noble/curves/ed25519.js";

/** RFC 8410 PKCS#8 prefix for an Ed25519 private key given as its 32-byte seed. */
const PKCS8_PREFIX = new Uint8Array([
    0x30, 0x2e, 0x02, 0x01, 0x00, 0x30, 0x05, 0x06, 0x03, 0x2b, 0x65, 0x70, 0x04, 0x22, 0x04, 0x20
]);

/** The seeds behind the handles this module made where WebCrypto has no Ed25519. */
const seeds = new WeakMap<CryptoKey, Uint8Array>();

function unsupported(error: unknown): boolean {
    return (error as { name?: unknown } | null)?.name === "NotSupportedError";
}

/** The signing pair of a 32-byte seed. The private half is non-extractable. */
export async function ed25519KeyPair(seed: Uint8Array): Promise<{ privateKey: CryptoKey; publicKey: Uint8Array }> {
    const pkcs8 = new Uint8Array(PKCS8_PREFIX.length + seed.length);
    pkcs8.set(PKCS8_PREFIX);
    pkcs8.set(seed, PKCS8_PREFIX.length);
    try {
        // Imported extractable once only to read the public half out as a JWK; the
        // key handed back is a second, non-extractable import of the same seed.
        const readable = await crypto.subtle.importKey("pkcs8", pkcs8, "Ed25519", true, ["sign"]);
        const jwk = await crypto.subtle.exportKey("jwk", readable);
        const privateKey = await crypto.subtle.importKey("pkcs8", pkcs8, "Ed25519", false, ["sign"]);
        const x = (jwk.x ?? "").replace(/-/g, "+").replace(/_/g, "/");
        const binary = atob(x + "=".repeat((4 - (x.length % 4)) % 4));
        return { privateKey, publicKey: Uint8Array.from(binary, (char) => char.charCodeAt(0)) };
    } catch (error) {
        if (!unsupported(error)) throw error;
        const privateKey = Object.freeze({
            type: "private",
            extractable: false,
            algorithm: Object.freeze({ name: "Ed25519" }),
            usages: ["sign"]
        }) as unknown as CryptoKey;
        seeds.set(privateKey, seed.slice());
        return { privateKey, publicKey: ed25519.getPublicKey(seed) };
    } finally {
        pkcs8.fill(0);
    }
}

/** A signature under a key from `ed25519KeyPair`. */
export async function signEd25519(privateKey: CryptoKey, message: Uint8Array): Promise<Uint8Array> {
    const seed = seeds.get(privateKey);
    if (seed) return ed25519.sign(message, seed);
    return new Uint8Array(await crypto.subtle.sign("Ed25519", privateKey, owned(message)));
}

/** Whether `signature` is `publicKey`'s (raw, 32 bytes) over `message`; false on anything malformed. */
export async function verifyEd25519(publicKey: Uint8Array, signature: Uint8Array, message: Uint8Array): Promise<boolean> {
    try {
        let key: CryptoKey;
        try {
            key = await crypto.subtle.importKey("raw", owned(publicKey), "Ed25519", false, ["verify"]);
        } catch (error) {
            if (!unsupported(error)) return false;
            // Strict RFC 8032, as WebCrypto reads it, not the looser ZIP-215.
            return ed25519.verify(signature, message, publicKey, { zip215: false });
        }
        return await crypto.subtle.verify("Ed25519", key, owned(signature), owned(message));
    } catch {
        return false;
    }
}
