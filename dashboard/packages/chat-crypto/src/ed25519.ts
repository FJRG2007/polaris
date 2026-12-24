/**
 * Every Ed25519 operation chat and Drive encryption make.
 *
 * WebCrypto only has Ed25519 from Chromium 137, and an Android app runs on
 * whatever Android System WebView its phone has: an older one threw on every
 * signature, so no signed history key or message ever opened (BUG-0450). The
 * platform is asked once; where it has Ed25519, keys stay non-extractable
 * `CryptoKey`s as before. Where it has not, `@noble/curves` makes the same
 * RFC 8032 signatures.
 *
 * The trade-off of that path: the seed is bytes in this page's memory rather
 * than a key the page cannot read back, so a script running in the page could
 * copy it. It is derived from the account or Drive key, which the page already
 * holds as bytes at that moment; here it stays in a private field, never handed
 * out, logged or stored. JavaScript cannot promise to wipe it: it lasts until
 * the key handle is collected.
 */

import { ed25519 } from "@noble/curves/ed25519.js";
import { fromBase64Url, owned, randomBytes, toBase64Url } from "./bytes";

const SEED_BYTES = 32;
const PUBLIC_KEY_BYTES = 32;
const SIGNATURE_BYTES = 64;

/** RFC 8410 PKCS#8 prefix for an Ed25519 private key given as its 32-byte seed. */
const PKCS8_PREFIX = new Uint8Array([
    0x30, 0x2e, 0x02, 0x01, 0x00, 0x30, 0x05, 0x06, 0x03, 0x2b, 0x65, 0x70, 0x04, 0x22, 0x04, 0x20
]);

/** A private key where the platform has no Ed25519. A private field: not printed, serialized or cloned. */
class SeedKey {
    readonly #seed: Uint8Array;

    constructor(seed: Uint8Array) {
        this.#seed = owned(seed);
    }

    sign(message: Uint8Array): Uint8Array {
        return ed25519.sign(message, this.#seed);
    }
}

/** A handle to a private key: only `signEd25519` uses it. */
export type Ed25519PrivateKey = CryptoKey | SeedKey;

export interface Ed25519KeyPair {
    readonly privateKey: Ed25519PrivateKey;
    readonly publicKey: Uint8Array;
}

/** RFC 8032, section 7.1, test 1: an empty message. */
const PROBE = {
    seed: "nWGxne_9WmC6hEr0kuwsxERJxWl7MmkZcDusAxyuf2A",
    publicKey: "11qYAYKxCrfVS_7TyWQHOg7hcvPapiMlrwIaaPcHURo",
    signature:
        "5VZDAMNgrHKQhuLMgG6CioSHfx645dl02HPgZSJJAVVfuIIVkKM7rMYeOXAc-bRr0lv18FlbviRlUUFDjnoQCw"
};

let native: Promise<boolean> | null = null;

/** Whether the platform's own Ed25519 works, asked once per page. */
function hasNativeEd25519(): Promise<boolean> {
    native ??= (async () => {
        try {
            const nothing = new Uint8Array(0);
            const privateKey = await importPkcs8(fromBase64Url(PROBE.seed), false);
            const publicKey = await importPublic(fromBase64Url(PROBE.publicKey));
            const signature = new Uint8Array(
                await crypto.subtle.sign("Ed25519", privateKey, nothing)
            );
            return (
                toBase64Url(signature) === PROBE.signature &&
                (await crypto.subtle.verify("Ed25519", publicKey, signature, nothing))
            );
        } catch {
            return false;
        }
    })();
    return native;
}

async function importPkcs8(seed: Uint8Array, extractable: boolean): Promise<CryptoKey> {
    const pkcs8 = new Uint8Array(PKCS8_PREFIX.length + seed.length);
    pkcs8.set(PKCS8_PREFIX);
    pkcs8.set(seed, PKCS8_PREFIX.length);
    try {
        return await crypto.subtle.importKey("pkcs8", pkcs8, "Ed25519", extractable, ["sign"]);
    } finally {
        pkcs8.fill(0);
    }
}

function importPublic(publicKey: Uint8Array): Promise<CryptoKey> {
    return crypto.subtle.importKey("raw", owned(publicKey), "Ed25519", false, ["verify"]);
}

/** The pair a 32-byte seed makes. The caller still owns, and wipes, `seed`. */
export async function ed25519KeyPairFromSeed(seed: Uint8Array): Promise<Ed25519KeyPair> {
    if (seed.length !== SEED_BYTES) throw new RangeError("An Ed25519 seed is 32 bytes");
    if (!(await hasNativeEd25519()))
        return { privateKey: new SeedKey(seed), publicKey: ed25519.getPublicKey(seed) };
    // Imported extractable once only to read the public half out as a JWK; the
    // key handed back is a second, non-extractable import of the same seed.
    const jwk = await crypto.subtle.exportKey("jwk", await importPkcs8(seed, true));
    return { privateKey: await importPkcs8(seed, false), publicKey: fromBase64Url(jwk.x ?? "") };
}

/** A brand-new pair. */
export async function generateEd25519KeyPair(): Promise<Ed25519KeyPair> {
    const seed = randomBytes(SEED_BYTES);
    try {
        return await ed25519KeyPairFromSeed(seed);
    } finally {
        seed.fill(0);
    }
}

export async function signEd25519(
    privateKey: Ed25519PrivateKey,
    message: Uint8Array
): Promise<Uint8Array> {
    if (privateKey instanceof SeedKey) return privateKey.sign(message);
    return new Uint8Array(await crypto.subtle.sign("Ed25519", privateKey, owned(message)));
}

/**
 * The fallback's check, never looser than the platform's: RFC 8032 encodings
 * only, and a public key or `R` outside the prime-order group is refused, so
 * its cofactored equation cannot accept what a cofactorless one would not.
 */
function verifiesWithoutPlatform(
    publicKey: Uint8Array,
    signature: Uint8Array,
    message: Uint8Array
): boolean {
    const inGroup = (bytes: Uint8Array) => ed25519.Point.fromBytes(bytes, false).isTorsionFree();
    return (
        ed25519.verify(signature, message, publicKey, { zip215: false }) &&
        inGroup(publicKey) &&
        inGroup(signature.subarray(0, 32))
    );
}

/** Whether `signature` is `publicKey`'s (raw, 32 bytes) over `message`. False for anything malformed. */
export async function verifyEd25519(
    publicKey: Uint8Array,
    signature: Uint8Array,
    message: Uint8Array
): Promise<boolean> {
    if (publicKey.length !== PUBLIC_KEY_BYTES || signature.length !== SIGNATURE_BYTES) return false;
    try {
        if (!(await hasNativeEd25519()))
            return verifiesWithoutPlatform(publicKey, signature, message);
        return await crypto.subtle.verify(
            "Ed25519",
            await importPublic(publicKey),
            owned(signature),
            owned(message)
        );
    } catch {
        return false;
    }
}
