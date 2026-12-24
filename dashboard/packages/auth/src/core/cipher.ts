/**
 * Encryption at rest for the second-factor secrets: `TwoFactor.secret`, the
 * `TwoFactor.backupCodes` JSON list, and whatever else is sealed with the
 * instance secret (the instance-transfer bundle).
 *
 * Every such value an installed Polaris holds is lower-case hex of
 * `nonce(24) || ciphertext || tag(16)` under XChaCha20-Poly1305, keyed by
 * SHA-256 of the UTF-8 instance secret. Decryption accepts upper-case hex too,
 * as it always has.
 *
 * The cipher and the key derivation are separate interfaces, so either can be
 * replaced. The legacy form carries no marker; a newer scheme writes
 * `$<id>$...`, which hex can never start with. `openSealed` reports `outdated`
 * when a value opened under a scheme other than the current one, so the caller
 * can seal it again on the spot.
 */

import { createHash } from "node:crypto";
import { xchacha20poly1305 } from "@noble/ciphers/chacha.js";
import { bytesToHex, hexToBytes, managedNonce, utf8ToBytes } from "@noble/ciphers/utils.js";

/** Turns the instance secret into a key of the cipher's size. */
export interface KeyDerivation {
    /** Stable name, recorded in the migration ledger; never reused. */
    readonly id: string;
    derive(secret: string): Uint8Array;
}

export interface SealScheme {
    /** Stable name, recorded in the migration ledger; never reused. */
    readonly id: string;
    owns(sealed: string): boolean;
    seal(secret: string, plaintext: string): string;
    open(secret: string, sealed: string): string;
}

/** SHA-256 of the UTF-8 secret, used as the key directly. */
export const SHA256_KEY: KeyDerivation = {
    id: "sha256",
    derive: (secret) => new Uint8Array(createHash("sha256").update(secret, "utf8").digest())
};

/** The legacy unmarked hex form described above. */
export const XCHACHA20POLY1305_HEX: SealScheme = {
    id: "xchacha20poly1305-sha256-hex",
    owns: (sealed) => !sealed.startsWith("$"),
    seal: (secret, plaintext) =>
        bytesToHex(
            managedNonce(xchacha20poly1305)(SHA256_KEY.derive(secret)).encrypt(
                utf8ToBytes(plaintext)
            )
        ),
    open: (secret, sealed) =>
        new TextDecoder().decode(
            managedNonce(xchacha20poly1305)(SHA256_KEY.derive(secret)).decrypt(hexToBytes(sealed))
        )
};

/** Schemes a value opens in; the first is the one new values are sealed in. */
export const SEAL_SCHEMES: readonly SealScheme[] = [XCHACHA20POLY1305_HEX];

export function seal(
    secret: string,
    plaintext: string,
    schemes: readonly SealScheme[] = SEAL_SCHEMES
): string {
    return (schemes[0] as SealScheme).seal(secret, plaintext);
}

export interface Opened {
    readonly plaintext: string;
    /** Opened under a scheme other than the current one: seal it again. */
    readonly outdated: boolean;
}

/** Opens a sealed value; throws on a wrong secret, a tampered value or bad hex. */
export function openSealed(
    secret: string,
    sealed: string,
    schemes: readonly SealScheme[] = SEAL_SCHEMES
): Opened {
    const scheme = schemes.find((candidate) => candidate.owns(sealed));
    if (!scheme) throw new Error("Unrecognized sealed value");
    return { plaintext: scheme.open(secret, sealed), outdated: scheme !== schemes[0] };
}

/** `openSealed` reduced to the plaintext. */
export function unseal(secret: string, sealed: string): string {
    return openSealed(secret, sealed).plaintext;
}
