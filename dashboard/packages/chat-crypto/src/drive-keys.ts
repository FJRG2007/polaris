/**
 * Drive's key hierarchy (docs/drive-e2ee-proposal.md 3.2, 3.8, 3.13).
 *
 *     DK   Drive key, 32 random bytes per account; its Ed25519 and X-Wing pairs
 *          are derived from it. Sealed under the account key AK (below).
 *     RK   root folder key, sealed to DK's X-Wing public key
 *     FK   folder key, wrapped by its parent's FK, bound to (node, parent, key version)
 *     CK   content key per file version, wrapped by its folder's FK, bound to (node, version)
 *     name AES-256-GCM(FK, padded metadata JSON, aad = node id); lookup tag HMAC(FK, name)
 *     IK   index key = HKDF(FK, "index" || epoch)
 *
 * 3.13 kept DK off AK because chat's organization quorum could rebuild AK.
 * That quorum is gone (VULN-0056): AK is now opened only by the person's own
 * locks - password, device, passkey PRF, QR approval and the printable
 * recovery kit. Sealing DK under AK therefore gives Drive every one of those
 * locks, and nothing else, without a second set to keep in step.
 *
 * Every wrap is AES-256-GCM with a random nonce and its binding in the AAD,
 * so a wrapped key cannot be replayed under another node, parent, version or
 * purpose; a server choosing where a key "belongs" is refused at open. Records
 * a server could inject (a folder, a version, a share) are signed with the
 * writer's Drive signing key (`signDriveRecord`).
 */

import { signEd25519, verifyEd25519, type Ed25519KeyPair, type Ed25519PrivateKey } from "./ed25519";
import { XWing } from "@hpke/hybridkem-x-wing";
import { openHybrid, sealHybrid } from "./hybrid-envelope";
import { canonical, concat, owned, randomBytes } from "./bytes";
import { accountHpkeKeyPair, accountSigningKeyPair } from "./account-key";

export const DRIVE_KEY_BYTES = 32;
export const FOLDER_KEY_BYTES = 32;
const WRAP_VERSION = 1;
const NONCE_BYTES = 12;
const TAG_BYTES = 16;
const LABEL = "polaris/drive-e2ee/keys/v1";
/** Sealed names are padded to a multiple of this, so a name's length shows only roughly. */
const NAME_BUCKET = 64;

export class DriveKeyError extends Error {
    constructor() {
        super("The key could not be opened");
        this.name = "DriveKeyError";
    }
}

export type WrapPurpose = "drive-key" | "folder" | "content" | "share-link" | "thumbnail";

async function hkdf(secret: Uint8Array, info: Uint8Array): Promise<Uint8Array> {
    const base = await crypto.subtle.importKey("raw", owned(secret), "HKDF", false, ["deriveBits"]);
    return new Uint8Array(
        await crypto.subtle.deriveBits(
            { name: "HKDF", hash: "SHA-256", salt: new Uint8Array(32), info: owned(info) },
            base,
            256
        )
    );
}

async function aesKey(secret: Uint8Array, usage: "encrypt" | "decrypt"): Promise<CryptoKey> {
    if (secret.length !== 32) throw new RangeError("A wrapping key is 32 bytes");
    return crypto.subtle.importKey("raw", owned(secret), "AES-GCM", false, [usage]);
}

const aadOf = (purpose: WrapPurpose, binding: ReadonlyArray<string | number>) =>
    owned(canonical(LABEL, "wrap", WRAP_VERSION, purpose, ...binding));

/**
 * A key of all zeros is a key that was wiped while something still held it
 * (a closed session under a running upload), never one that was generated:
 * sealing under it, or sealing it, would publish what it guards.
 */
function refuseWiped(key: Uint8Array): void {
    if (key.every((byte) => byte === 0)) throw new RangeError("A wiped key cannot be used");
}

/** `key` sealed under `wrappingKey`, bound to `purpose` and `binding`: version(1) || nonce(12) || ciphertext. */
export async function wrapKey(
    wrappingKey: Uint8Array,
    key: Uint8Array,
    purpose: WrapPurpose,
    binding: ReadonlyArray<string | number>
): Promise<Uint8Array> {
    refuseWiped(wrappingKey);
    refuseWiped(key);
    const iv = owned(randomBytes(NONCE_BYTES));
    const sealed = await crypto.subtle.encrypt(
        { name: "AES-GCM", iv, additionalData: aadOf(purpose, binding) },
        await aesKey(wrappingKey, "encrypt"),
        owned(key)
    );
    return concat(Uint8Array.of(WRAP_VERSION), iv, new Uint8Array(sealed));
}

/** The key back from `wrapKey`; one coarse error for every failure, including a binding that differs. */
export async function unwrapKey(
    wrappingKey: Uint8Array,
    wrapped: Uint8Array,
    purpose: WrapPurpose,
    binding: ReadonlyArray<string | number>
): Promise<Uint8Array> {
    if (wrapped.length < 1 + NONCE_BYTES + TAG_BYTES || wrapped[0] !== WRAP_VERSION)
        throw new DriveKeyError();
    try {
        const opened = await crypto.subtle.decrypt(
            {
                name: "AES-GCM",
                iv: owned(wrapped.subarray(1, 1 + NONCE_BYTES)),
                additionalData: aadOf(purpose, binding)
            },
            await aesKey(wrappingKey, "decrypt"),
            owned(wrapped.subarray(1 + NONCE_BYTES))
        );
        return new Uint8Array(opened);
    } catch {
        throw new DriveKeyError();
    }
}

export function generateDriveKey(): Uint8Array {
    return randomBytes(DRIVE_KEY_BYTES);
}

/** A fresh folder key (also a root key). */
export function generateFolderKey(): Uint8Array {
    return randomBytes(FOLDER_KEY_BYTES);
}

/**
 * DK's two pairs. The seeds are HKDF outputs under Drive labels, so they share
 * nothing with the account key's own pairs even though the same derivation
 * code turns a seed into a pair.
 */
async function driveSeed(driveKey: Uint8Array, purpose: string): Promise<Uint8Array> {
    if (driveKey.length !== DRIVE_KEY_BYTES) throw new RangeError("A Drive key is 32 bytes");
    return hkdf(driveKey, canonical(LABEL, "dk", purpose));
}

export async function driveSigningKeyPair(driveKey: Uint8Array): Promise<Ed25519KeyPair> {
    const seed = await driveSeed(driveKey, "sign-ed25519");
    try {
        return await accountSigningKeyPair(seed);
    } finally {
        seed.fill(0);
    }
}

export async function driveHpkeKeyPair(driveKey: Uint8Array): Promise<CryptoKeyPair> {
    const seed = await driveSeed(driveKey, "hpke-xwing");
    try {
        return await accountHpkeKeyPair(seed);
    } finally {
        seed.fill(0);
    }
}

export interface DrivePublicKeys {
    readonly signPublicKey: Uint8Array;
    readonly hpkePublicKey: Uint8Array;
}

export async function drivePublicKeys(driveKey: Uint8Array): Promise<DrivePublicKeys> {
    const [{ publicKey: signPublicKey }, hpke] = await Promise.all([
        driveSigningKeyPair(driveKey),
        driveHpkeKeyPair(driveKey)
    ]);
    return {
        signPublicKey,
        hpkePublicKey: new Uint8Array(await new XWing().serializePublicKey(hpke.publicKey))
    };
}

/** What DK is bound to when it is sealed under AK. */
export interface DriveKeyBinding {
    readonly userId: string;
    readonly dkVersion: number;
    readonly akVersion: number;
}

async function akWrappingKey(accountKey: Uint8Array): Promise<Uint8Array> {
    if (accountKey.length !== 32) throw new RangeError("An account key is 32 bytes");
    return hkdf(accountKey, canonical(LABEL, "ak-wraps-dk"));
}

/** DK sealed under the account key, for the server to keep. */
export async function sealDriveKey(
    accountKey: Uint8Array,
    driveKey: Uint8Array,
    binding: DriveKeyBinding
): Promise<Uint8Array> {
    const wrapping = await akWrappingKey(accountKey);
    try {
        return await wrapKey(wrapping, driveKey, "drive-key", [
            binding.userId,
            binding.dkVersion,
            binding.akVersion
        ]);
    } finally {
        wrapping.fill(0);
    }
}

export async function openDriveKey(
    accountKey: Uint8Array,
    envelope: Uint8Array,
    binding: DriveKeyBinding
): Promise<Uint8Array> {
    const wrapping = await akWrappingKey(accountKey);
    try {
        const key = await unwrapKey(wrapping, envelope, "drive-key", [
            binding.userId,
            binding.dkVersion,
            binding.akVersion
        ]);
        if (key.length !== DRIVE_KEY_BYTES) throw new DriveKeyError();
        return key;
    } finally {
        wrapping.fill(0);
    }
}

/**
 * A folder key sealed to somebody's Drive public key: the root key sealed to
 * its own owner, or a share to another person (3.8). The binding names who
 * it is for, so an envelope sealed to one person cannot be presented as
 * another's.
 */
export function sealFolderKeyTo(
    recipientHpkePublicKey: Uint8Array,
    folderKey: Uint8Array,
    purpose: "root" | "share",
    binding: { nodeId: string; recipientId: string; keyVersion: number }
): Promise<Uint8Array> {
    return sealHybrid(recipientHpkePublicKey, folderKey, `drive-${purpose}`, [
        binding.nodeId,
        binding.recipientId,
        binding.keyVersion
    ]);
}

export async function openFolderKeyFrom(
    hpkePrivateKey: CryptoKey,
    envelope: Uint8Array,
    purpose: "root" | "share",
    binding: { nodeId: string; recipientId: string; keyVersion: number }
): Promise<Uint8Array> {
    try {
        const key = await openHybrid(hpkePrivateKey, envelope, `drive-${purpose}`, [
            binding.nodeId,
            binding.recipientId,
            binding.keyVersion
        ]);
        if (key.length !== FOLDER_KEY_BYTES) throw new DriveKeyError();
        return key;
    } catch {
        throw new DriveKeyError();
    }
}

/** A child folder's key wrapped by its parent's: a move rewraps this one key, whatever the subtree holds. */
export function wrapFolderKey(
    parentKey: Uint8Array,
    folderKey: Uint8Array,
    binding: { nodeId: string; parentId: string; keyVersion: number }
): Promise<Uint8Array> {
    return wrapKey(parentKey, folderKey, "folder", [
        binding.nodeId,
        binding.parentId,
        binding.keyVersion
    ]);
}

export function unwrapFolderKey(
    parentKey: Uint8Array,
    wrapped: Uint8Array,
    binding: { nodeId: string; parentId: string; keyVersion: number }
): Promise<Uint8Array> {
    return unwrapKey(parentKey, wrapped, "folder", [
        binding.nodeId,
        binding.parentId,
        binding.keyVersion
    ]);
}

/** A file version's content key wrapped by its folder's key. */
export function wrapContentKey(
    folderKey: Uint8Array,
    contentKey: Uint8Array,
    binding: { nodeId: string; versionId: string; keyVersion: number }
): Promise<Uint8Array> {
    return wrapKey(folderKey, contentKey, "content", [
        binding.nodeId,
        binding.versionId,
        binding.keyVersion
    ]);
}

export function unwrapContentKey(
    folderKey: Uint8Array,
    wrapped: Uint8Array,
    binding: { nodeId: string; versionId: string; keyVersion: number }
): Promise<Uint8Array> {
    return unwrapKey(folderKey, wrapped, "content", [
        binding.nodeId,
        binding.versionId,
        binding.keyVersion
    ]);
}

/** What a node's sealed metadata holds: its name and the facts the listing shows. */
export interface NodeMetadata {
    readonly name: string;
    /** Clear size in bytes (files). */
    readonly size?: number;
    readonly mimeType?: string;
    /** Milliseconds since the epoch, as the person's device saw it. */
    readonly modifiedAt?: number;
    readonly [extra: string]: unknown;
}

const nameAad = (nodeId: string) => owned(canonical(LABEL, "name", nodeId));

async function nameKey(folderKey: Uint8Array, purpose: "name" | "name-tag"): Promise<Uint8Array> {
    if (folderKey.length !== FOLDER_KEY_BYTES) throw new RangeError("A folder key is 32 bytes");
    refuseWiped(folderKey);
    return hkdf(folderKey, canonical(LABEL, purpose));
}

/** A node's name and metadata sealed under its parent folder's key, padded to a 64-byte bucket. */
export async function sealMetadata(
    parentKey: Uint8Array,
    nodeId: string,
    metadata: NodeMetadata
): Promise<Uint8Array> {
    if (!metadata.name) throw new RangeError("A node has a name");
    const json = new TextEncoder().encode(JSON.stringify(metadata));
    // A 4-byte length, then the JSON, then zero padding up to the bucket.
    const padded = new Uint8Array(Math.ceil((json.length + 4) / NAME_BUCKET) * NAME_BUCKET);
    new DataView(padded.buffer).setUint32(0, json.length);
    padded.set(json, 4);
    const secret = await nameKey(parentKey, "name");
    try {
        const iv = owned(randomBytes(NONCE_BYTES));
        const sealed = await crypto.subtle.encrypt(
            { name: "AES-GCM", iv, additionalData: nameAad(nodeId) },
            await aesKey(secret, "encrypt"),
            padded
        );
        return concat(Uint8Array.of(WRAP_VERSION), iv, new Uint8Array(sealed));
    } finally {
        secret.fill(0);
    }
}

export async function openMetadata(
    parentKey: Uint8Array,
    nodeId: string,
    sealed: Uint8Array
): Promise<NodeMetadata> {
    if (sealed.length < 1 + NONCE_BYTES + TAG_BYTES + 4 || sealed[0] !== WRAP_VERSION)
        throw new DriveKeyError();
    const secret = await nameKey(parentKey, "name");
    try {
        const padded = new Uint8Array(
            await crypto.subtle.decrypt(
                {
                    name: "AES-GCM",
                    iv: owned(sealed.subarray(1, 1 + NONCE_BYTES)),
                    additionalData: nameAad(nodeId)
                },
                await aesKey(secret, "decrypt"),
                owned(sealed.subarray(1 + NONCE_BYTES))
            )
        );
        const length = new DataView(padded.buffer).getUint32(0);
        if (length + 4 > padded.length) throw new DriveKeyError();
        const value = JSON.parse(
            new TextDecoder("utf-8", { fatal: true }).decode(padded.subarray(4, 4 + length))
        ) as unknown;
        if (
            !value ||
            typeof value !== "object" ||
            typeof (value as { name?: unknown }).name !== "string" ||
            !(value as { name: string }).name
        )
            throw new DriveKeyError();
        return value as NodeMetadata;
    } catch {
        throw new DriveKeyError();
    } finally {
        secret.fill(0);
    }
}

/**
 * The name as the duplicate check sees it: Unicode NFC, case folded. Two names
 * that differ only in case are one name, as they are on the Windows and macOS
 * file systems a sync client writes to.
 */
export function normalizeName(name: string): string {
    return name.normalize("NFC").toLowerCase();
}

/**
 * HMAC(FK, normalized name): lets the server refuse a duplicate name in one
 * folder without reading it. It leaks only that two names in one folder are
 * equal, and a tag means nothing outside its folder.
 */
export async function nameTag(parentKey: Uint8Array, name: string): Promise<Uint8Array> {
    const secret = await nameKey(parentKey, "name-tag");
    try {
        const mac = await crypto.subtle.importKey(
            "raw",
            owned(secret),
            { name: "HMAC", hash: "SHA-256" },
            false,
            ["sign"]
        );
        return new Uint8Array(
            await crypto.subtle.sign(
                "HMAC",
                mac,
                owned(new TextEncoder().encode(normalizeName(name)))
            )
        );
    } finally {
        secret.fill(0);
    }
}

/** IK for a folder scope and epoch (3.6): a removed member never holds the next epoch's key. */
export function indexKey(folderKey: Uint8Array, epoch: number): Promise<Uint8Array> {
    if (folderKey.length !== FOLDER_KEY_BYTES) throw new RangeError("A folder key is 32 bytes");
    return hkdf(folderKey, canonical(LABEL, "index", epoch));
}

/** What a writer signs: a purpose and the canonical fields of the record. */
export type DriveRecordPurpose = "folder" | "version" | "share" | "rotation" | "root";

const recordBytes = (
    purpose: DriveRecordPurpose,
    fields: ReadonlyArray<string | number | Uint8Array>
) => owned(canonical(LABEL, "record", purpose, ...fields));

/** Sign a record a server could otherwise inject or swap: a folder, a version, a share, a key rotation. */
export async function signDriveRecord(
    signingKey: Ed25519PrivateKey,
    purpose: DriveRecordPurpose,
    fields: ReadonlyArray<string | number | Uint8Array>
): Promise<Uint8Array> {
    return signEd25519(signingKey, recordBytes(purpose, fields));
}

/** Whether `signature` is the writer's over this record. Public values only. */
export async function verifyDriveRecord(
    signPublicKey: Uint8Array,
    signature: Uint8Array,
    purpose: DriveRecordPurpose,
    fields: ReadonlyArray<string | number | Uint8Array>
): Promise<boolean> {
    try {
        return await verifyEd25519(signPublicKey, signature, recordBytes(purpose, fields));
    } catch {
        return false;
    }
}

/** What the root envelope's signature covers: whose it is, the Drive key version it is sealed to, and the envelope itself. */
export interface RootEnvelopeBinding {
    readonly userId: string;
    readonly dkVersion: number;
}

const rootRecord = (binding: RootEnvelopeBinding, rootEnvelope: Uint8Array) => [
    binding.userId,
    binding.dkVersion,
    rootEnvelope
];

/**
 * The owner's signature over the root folder key's envelope, with DK's own
 * signing key. The envelope is sealed to a public key, which anyone can do;
 * the signature is what ties the root key to the holder of DK.
 */
export function signRootEnvelope(
    signingKey: Ed25519PrivateKey,
    binding: RootEnvelopeBinding,
    rootEnvelope: Uint8Array
): Promise<Uint8Array> {
    return signDriveRecord(signingKey, "root", rootRecord(binding, rootEnvelope));
}

/** Whether `signature` is DK's over this root envelope, for this account and Drive key version. */
export function verifyRootEnvelope(
    signPublicKey: Uint8Array,
    signature: Uint8Array,
    binding: RootEnvelopeBinding,
    rootEnvelope: Uint8Array
): Promise<boolean> {
    return verifyDriveRecord(signPublicKey, signature, "root", rootRecord(binding, rootEnvelope));
}

/**
 * A grant's own X-Wing pair (decision 6): the server keeps the private half
 * under its master key for the grant's lifetime, and the owner's approving
 * device seals the one item's key to the public half.
 */
export async function generateGrantKeyPair(): Promise<{
    publicKey: Uint8Array;
    privateKey: Uint8Array;
}> {
    const kem = new XWing();
    const pair = await kem.generateKeyPair();
    return {
        publicKey: new Uint8Array(await kem.serializePublicKey(pair.publicKey)),
        privateKey: new Uint8Array(await kem.serializePrivateKey(pair.privateKey))
    };
}

/** The item's key sealed to a grant, bound to that grant and that item only. */
export function sealKeyToGrant(
    grantPublicKey: Uint8Array,
    key: Uint8Array,
    binding: { grantId: string; nodeId: string }
): Promise<Uint8Array> {
    return sealHybrid(grantPublicKey, key, "drive-grant", [binding.grantId, binding.nodeId]);
}

export async function openKeyFromGrant(
    grantPrivateKey: Uint8Array,
    envelope: Uint8Array,
    binding: { grantId: string; nodeId: string }
): Promise<Uint8Array> {
    try {
        const privateKey = await new XWing().deserializePrivateKey(owned(grantPrivateKey));
        return await openHybrid(privateKey, envelope, "drive-grant", [
            binding.grantId,
            binding.nodeId
        ]);
    } catch {
        throw new DriveKeyError();
    }
}
