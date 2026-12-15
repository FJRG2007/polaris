/**
 * Hybrid account signatures: Ed25519 and ML-DSA-65 (FIPS 204) over the same
 * message, both of which must verify.
 *
 * Two formats, told apart by the length of the published key, never by anything
 * the signer says:
 *
 *   - 32 bytes: the Ed25519 key every record published before the first
 *     rotation carries. Its signatures are plain Ed25519 (64 bytes) and keep
 *     verifying, so nothing already stored or signed is invalidated.
 *   - `HYBRID_PUBLIC_BYTES`: the Ed25519 key then the ML-DSA-65 key, published by
 *     a rotation. Its signature is the Ed25519 one then the ML-DSA one
 *     (`HYBRID_SIGNATURE_BYTES`). An Ed25519-only signature under a hybrid key is
 *     refused: a forger who can break only one of the two algorithms gets nothing.
 *
 * ML-DSA runs through @noble/post-quantum (pinned; validated against the NIST
 * ACVP vectors, not independently audited). The Ed25519 half stays the platform's
 * WebCrypto, so the classical guarantee is exactly what it was.
 */

import { ml_dsa65 } from "@noble/post-quantum/ml-dsa.js";
import {
    accountPqSigningKeyPair,
    accountSigningKeyPair,
    ED25519_PUBLIC_BYTES,
    HYBRID_PUBLIC_BYTES,
    ML_DSA_PUBLIC_BYTES
} from "./account-key";
import { owned } from "./bytes";

export const ED25519_SIGNATURE_BYTES = 64;
/** ML-DSA-65 signature size (FIPS 204). */
export const ML_DSA_SIGNATURE_BYTES = 3309;
export const HYBRID_SIGNATURE_BYTES = ED25519_SIGNATURE_BYTES + ML_DSA_SIGNATURE_BYTES;

/** Domain separation of the ML-DSA half: a signature made for another purpose never verifies here. */
const CONTEXT = new TextEncoder().encode("polaris/chat-e2ee/hybrid-signature/v1");

/** Which format a published signing key is, or null when it is neither. */
export function signingKeyFormat(publicKey: Uint8Array): "ed25519" | "hybrid" | null {
    if (publicKey.length === ED25519_PUBLIC_BYTES) return "ed25519";
    return publicKey.length === HYBRID_PUBLIC_BYTES ? "hybrid" : null;
}

/**
 * Sign as the account. `published` is the signing key the account has published
 * for the key generation being signed under: a hybrid one gets a hybrid
 * signature, anything else (or none) the Ed25519 one it always had.
 */
export async function signAsAccount(
    accountKey: Uint8Array,
    message: Uint8Array,
    published?: Uint8Array
): Promise<Uint8Array> {
    const { privateKey } = await accountSigningKeyPair(accountKey);
    const ed = new Uint8Array(await crypto.subtle.sign("Ed25519", privateKey, owned(message)));
    if (!published || signingKeyFormat(published) !== "hybrid") return ed;
    const { secretKey } = await accountPqSigningKeyPair(accountKey);
    try {
        const out = new Uint8Array(HYBRID_SIGNATURE_BYTES);
        out.set(ed);
        out.set(ml_dsa65.sign(message, secretKey, { context: CONTEXT }), ED25519_SIGNATURE_BYTES);
        return out;
    } finally {
        secretKey.fill(0);
    }
}

async function verifyEd25519(
    publicKey: Uint8Array,
    message: Uint8Array,
    signature: Uint8Array
): Promise<boolean> {
    const key = await crypto.subtle.importKey("raw", owned(publicKey), "Ed25519", false, [
        "verify"
    ]);
    return crypto.subtle.verify("Ed25519", key, owned(signature), owned(message));
}

/**
 * Whether `signature` is the account's over `message` under its published key,
 * in whichever format that key is. Never throws; a malformed or mismatched
 * length is false.
 */
export async function verifyAsAccount(
    publicKey: Uint8Array,
    message: Uint8Array,
    signature: Uint8Array
): Promise<boolean> {
    try {
        const format = signingKeyFormat(publicKey);
        if (format === "ed25519")
            return (
                signature.length === ED25519_SIGNATURE_BYTES &&
                (await verifyEd25519(publicKey, message, signature))
            );
        if (format !== "hybrid" || signature.length !== HYBRID_SIGNATURE_BYTES) return false;
        const pq = publicKey.subarray(ED25519_PUBLIC_BYTES);
        if (pq.length !== ML_DSA_PUBLIC_BYTES) return false;
        const [classical, post] = await Promise.all([
            verifyEd25519(
                publicKey.subarray(0, ED25519_PUBLIC_BYTES),
                message,
                signature.subarray(0, ED25519_SIGNATURE_BYTES)
            ),
            Promise.resolve(
                ml_dsa65.verify(signature.subarray(ED25519_SIGNATURE_BYTES), message, pq, {
                    context: CONTEXT
                })
            )
        ]);
        return classical && post;
    } catch {
        return false;
    }
}
