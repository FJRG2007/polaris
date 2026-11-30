/**
 * Account key generations (VULN-0058): how `AK` is replaced without losing
 * what the old one opens.
 *
 * The model is Keybase's per-user key: every new generation carries the one
 * before it sealed inside it, so whoever holds generation n opens n-1, n-2 and
 * so on down to the first, while a holder of an old generation learns nothing
 * about a newer one (book.keybase.io/docs/teams/puk). Past history keys stay
 * sealed to the generation they were made for and are opened through the
 * chain; everything sealed after the rotation goes to the new generation only.
 *
 *     chainKey  = HKDF-SHA256(AK(n+1), salt = empty, info = LABEL)
 *     envelope  = sealAccountKey(AK(n), chainKey, { userId, "generation", "next:<n+1>", n })
 *
 * The hand-over is signed twice, the way a Keybase sigchain link and an MLS
 * credential update (RFC 9420, 12.1.2) bind an old identity to a new one: the
 * old generation signs the new public keys (only a holder of the old key can
 * propose the change), and the new generation signs the same statement once
 * a device has kept it (the server commits only a key a device really holds).
 */

import { canonical } from "./bytes";
import type { AccountPublicKeys } from "./account-key";
import { importLockSecret, openAccountKey, sealAccountKey, type LockBinding } from "./locks";

const LABEL = "polaris/chat-e2ee/ak-generation/v1";
const STATEMENT = "polaris/chat-e2ee/ak-rotation/v1";

export interface RotationStatement {
    readonly userId: string;
    readonly fromVersion: number;
    readonly toVersion: number;
    readonly next: AccountPublicKeys;
}

function bindingFor(userId: string, previousVersion: number): LockBinding {
    if (!Number.isInteger(previousVersion) || previousVersion < 1) throw new RangeError("A generation version is a positive integer");
    return { userId, kind: "generation", lockId: `next:${previousVersion + 1}`, akVersion: previousVersion };
}

async function chainKey(nextAccountKey: Uint8Array): Promise<CryptoKey> {
    if (nextAccountKey.length !== 32) throw new RangeError("An account key is 32 bytes");
    const base = await crypto.subtle.importKey("raw", new Uint8Array(nextAccountKey), "HKDF", false, ["deriveBits"]);
    const bits = new Uint8Array(
        await crypto.subtle.deriveBits({ name: "HKDF", hash: "SHA-256", salt: new Uint8Array(0), info: new TextEncoder().encode(LABEL) }, base, 256)
    );
    try {
        return await importLockSecret(bits);
    } finally {
        bits.fill(0);
    }
}

/** Generation `previousVersion` sealed under the generation right after it. */
export async function sealPreviousGeneration(
    nextAccountKey: Uint8Array,
    previousAccountKey: Uint8Array,
    userId: string,
    previousVersion: number
): Promise<Uint8Array> {
    return sealAccountKey(previousAccountKey, await chainKey(nextAccountKey), bindingFor(userId, previousVersion));
}

/** The previous generation back from `sealPreviousGeneration`; `LockOpenError` for anything else. */
export async function openPreviousGeneration(
    nextAccountKey: Uint8Array,
    envelope: Uint8Array,
    userId: string,
    previousVersion: number
): Promise<Uint8Array> {
    return openAccountKey(envelope, await chainKey(nextAccountKey), bindingFor(userId, previousVersion));
}

/** The bytes both generations sign for one hand-over. */
export function rotationStatement(statement: RotationStatement): Uint8Array {
    if (statement.toVersion !== statement.fromVersion + 1) throw new RangeError("A rotation moves exactly one generation forward");
    return canonical(STATEMENT, statement.userId, statement.fromVersion, statement.toVersion, statement.next.signPublicKey, statement.next.hpkePublicKey);
}
