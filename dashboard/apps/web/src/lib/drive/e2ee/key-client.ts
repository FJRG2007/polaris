/**
 * The Drive key, browser half (docs/drive-e2ee-proposal.md 3.2, 3.13).
 *
 * - `setUpDriveKey` makes the account's Drive key from the account key this
 *   browser holds: DK sealed under AK, the root folder key sealed to DK, and
 *   DK's public halves published. Publishing a key turns nothing on.
 * - `openDriveKeys` opens DK and the root key on a browser that holds AK, and
 *   only when DK is the key the account published and the root envelope is
 *   signed by DK (or, for a root made before that signature was kept, proved
 *   against the account's own signed tree and signed then).
 * - `approveGrant` seals one item's key to an agent's grant, from this device.
 *
 * Neither key leaves this tab; the server only ever sees envelopes.
 */

import type { NodeView } from "./handler";
import type { DriveE2eeBody } from "./schemas";
import * as account from "@polaris/chat-crypto/account-key";
import { fromText, toText } from "@/lib/chat/e2ee/base64url";
import * as driveKeys from "@polaris/chat-crypto/drive-keys";
import * as deviceLock from "@polaris/chat-crypto/device-lock";
import { deviceStore, keyState, publishedKeyVerifier, servedGenerations } from "@/lib/chat/e2ee/account-key-client";

const ROUTE = "/api/drive/e2ee";
/** The first Drive key version of an account; it moves on with the account key (`nextDriveGeneration`). */
const FIRST_VERSION = 1;
/** The root folder's node id in key bindings. */
export const ROOT_NODE_ID = "root";

/** What the route answers to `state`. */
export interface DriveState {
    readonly userId: string;
    readonly served: "on" | "held" | "off";
    readonly state: "off" | "migrating" | "on" | "reverting";
    readonly padding: boolean;
    readonly hasRecoveryKit: boolean;
    readonly akVersion: number | null;
    readonly items: Readonly<Record<"plain" | "sealed" | "verified" | "purged", number>>;
    readonly key: {
        readonly dkVersion: number;
        readonly akVersion: number;
        readonly signPublicKey: string;
        readonly hpkePublicKey: string;
        readonly envelope: string;
        readonly rootEnvelope: string;
        /** DK's signature over the root envelope; null for a root made before it was kept. */
        readonly rootSignature: string | null;
    } | null;
}

/** What a folder record's signature covers. */
export const folderRecord = (node: { id: string; parentId: string; keyVersion: number }, wrappedKey: Uint8Array) => [node.id, node.parentId, node.keyVersion, wrappedKey];
/** What a file version record's signature covers. */
export const versionRecord = (node: { id: string; versionId: string }, size: number, manifest: Uint8Array, wrappedKey: Uint8Array) => [
    node.id,
    node.versionId,
    size,
    manifest,
    wrappedKey
];

/** Whether any of `signPublicKeys` signed this record: the current Drive key's, or one a rotation replaced. */
export async function signedByAny(
    signPublicKeys: ReadonlyArray<Uint8Array>,
    signature: Uint8Array,
    purpose: driveKeys.DriveRecordPurpose,
    fields: ReadonlyArray<string | number | Uint8Array>
): Promise<boolean> {
    for (const key of signPublicKeys) if (await driveKeys.verifyDriveRecord(key, signature, purpose, fields)) return true;
    return false;
}

function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
    if (a.length !== b.length) return false;
    let diff = 0;
    for (let index = 0; index < a.length; index++) diff |= a[index]! ^ b[index]!;
    return diff === 0;
}

async function post<T>(body: DriveE2eeBody): Promise<{ status: number; data: T | null; error: string | null }> {
    try {
        const response = await fetch(ROUTE, {
            method: "POST",
            headers: { "content-type": "application/json" },
            credentials: "same-origin",
            body: JSON.stringify(body)
        });
        const data = (await response.json().catch(() => null)) as (T & { error?: string }) | null;
        return { status: response.status, data: response.ok ? data : null, error: response.ok ? null : (data?.error ?? "failed") };
    } catch {
        return { status: 0, data: null, error: "failed" };
    }
}

export async function driveState(): Promise<DriveState | null> {
    return (await post<DriveState>({ op: "state" })).data;
}

/** The account key this browser holds, only while it is the published one. */
async function heldAccountKey(): Promise<{ userId: string; accountKey: Uint8Array; akVersion: number } | null> {
    const state = await keyState();
    if (!state?.accountKey) return null;
    const held = await deviceLock.openDeviceLock(deviceStore(), state.userId).catch(() => null);
    if (!held) return null;
    const akVersion = state.accountKey.akVersion;
    if (held.akVersion === akVersion && (await publishedKeyVerifier().verify(state.userId, akVersion, await account.accountPublicKeys(held.accountKey))))
        return { userId: state.userId, accountKey: held.accountKey, akVersion };
    held.accountKey.fill(0);
    return null;
}

export type SetUpResult = "created" | "exists" | "no-account-key" | "unavailable" | "failed";

/** Create and publish the account's Drive key from the account key this browser holds. */
export async function setUpDriveKey(): Promise<SetUpResult> {
    const state = await driveState();
    if (!state || state.served === "off") return "unavailable";
    if (state.key) return "exists";
    const held = await heldAccountKey();
    if (!held) return "no-account-key";
    const driveKey = driveKeys.generateDriveKey();
    const rootKey = driveKeys.generateFolderKey();
    try {
        const binding = { userId: held.userId, dkVersion: FIRST_VERSION, akVersion: held.akVersion };
        const published = await driveKeys.drivePublicKeys(driveKey);
        const [envelope, rootEnvelope, { privateKey: signingKey }] = await Promise.all([
            driveKeys.sealDriveKey(held.accountKey, driveKey, binding),
            driveKeys.sealFolderKeyTo(published.hpkePublicKey, rootKey, "root", { nodeId: ROOT_NODE_ID, recipientId: held.userId, keyVersion: FIRST_VERSION }),
            driveKeys.driveSigningKeyPair(driveKey)
        ]);
        const rootSignature = await driveKeys.signRootEnvelope(signingKey, { userId: held.userId, dkVersion: FIRST_VERSION }, rootEnvelope);
        const result = await post<{ created: true }>({
            op: "create-drive-key",
            dkVersion: FIRST_VERSION,
            akVersion: held.akVersion,
            signPublicKey: toText(published.signPublicKey),
            hpkePublicKey: toText(published.hpkePublicKey),
            envelope: toText(envelope),
            rootEnvelope: toText(rootEnvelope),
            rootSignature: toText(rootSignature)
        });
        if (result.data) return "created";
        return result.error === "exists" ? "exists" : "failed";
    } catch {
        return "failed";
    } finally {
        driveKey.fill(0);
        rootKey.fill(0);
        held.accountKey.fill(0);
    }
}

export interface OpenDriveKeys {
    readonly userId: string;
    readonly driveKey: Uint8Array;
    readonly rootKey: Uint8Array;
    /** The signing keys of the Drive key generations a rotation replaced, newest first: records signed before it verify against these. */
    readonly previousSignPublicKeys: ReadonlyArray<Uint8Array>;
}

/** Why the keys did not open: not held on this browser, or a root that did not prove out. */
export type OpenRefusal = "locked" | "unverified";

/**
 * DK and the root key, opened with the account key this browser holds. The
 * opened DK must derive the published public halves, so an envelope swapped by
 * the server (sealed under a key it chose) is refused rather than trusted, and
 * the root envelope must carry DK's signature: being sealed to DK's public
 * key alone says nothing about who sealed it.
 *
 * A root without a signature is one made before it was kept, or carried over
 * by a key rotation. It is trusted only once proved: by the signature of the
 * generation a rotation replaced, over a root envelope that opens to this same
 * key; or by a folder or file record directly under the root, signed by this
 * Drive key or one it replaced, whose wrapped key opens under that root key.
 * Proved, it is signed here and the signature stored. With nothing under the root there is nothing to prove it
 * by and nothing to lose, so a new root is made and signed instead.
 */
export async function openDriveKeysOrWhy(state?: DriveState | null, retried = false): Promise<OpenDriveKeys | OpenRefusal> {
    const current = state ?? (await driveState());
    if (!current?.key) return "locked";
    const held = await heldAccountKey();
    if (!held) return "locked";
    let driveKey: Uint8Array | null = null;
    let rootKey: Uint8Array | null = null;
    let generations: Generation[] = [];
    try {
        if (held.akVersion !== current.key.akVersion) return "locked";
        const key = current.key;
        driveKey = await driveKeys.openDriveKey(held.accountKey, fromText(key.envelope), {
            userId: held.userId,
            dkVersion: key.dkVersion,
            akVersion: key.akVersion
        });
        const derived = await driveKeys.drivePublicKeys(driveKey);
        const published = { signPublicKey: fromText(key.signPublicKey), hpkePublicKey: fromText(key.hpkePublicKey) };
        if (!account.samePublicKeys(derived, published)) return "locked";
        const { privateKey } = await driveKeys.driveHpkeKeyPair(driveKey);
        const rootEnvelope = fromText(key.rootEnvelope);
        rootKey = await driveKeys.openFolderKeyFrom(privateKey, rootEnvelope, "root", {
            nodeId: ROOT_NODE_ID,
            recipientId: held.userId,
            keyVersion: key.dkVersion
        });
        generations = await previousGenerations(held.userId, driveKey, key.dkVersion);
        const previousSignPublicKeys = generations.map((generation) => generation.signPublicKey);
        const binding = { userId: held.userId, dkVersion: key.dkVersion };
        if (key.rootSignature) {
            if (!(await driveKeys.verifyRootEnvelope(published.signPublicKey, fromText(key.rootSignature), binding, rootEnvelope))) return "unverified";
        } else {
            const adopted = await adoptUnsignedRoot({
                ...binding,
                driveKey,
                rootKey,
                rootEnvelope,
                hpkePublicKey: published.hpkePublicKey,
                signPublicKeys: [published.signPublicKey, ...previousSignPublicKeys],
                generations
            });
            if (adopted === "retry") return retried ? "unverified" : await openDriveKeysOrWhy(await driveState(), true);
            if (adopted === "unverified") return "unverified";
            if (adopted !== "proved") {
                rootKey.fill(0);
                rootKey = adopted;
            }
        }
        const opened: OpenDriveKeys = { userId: held.userId, driveKey, rootKey, previousSignPublicKeys };
        // Handed to the caller, who zeroes them.
        driveKey = null;
        rootKey = null;
        return opened;
    } catch {
        return "locked";
    } finally {
        driveKey?.fill(0);
        rootKey?.fill(0);
        for (const generation of generations) generation.driveKey.fill(0);
        held.accountKey.fill(0);
    }
}

/** `openDriveKeysOrWhy` for a caller that only needs to know whether the keys opened. */
export async function openDriveKeys(state?: DriveState | null): Promise<OpenDriveKeys | null> {
    const opened = await openDriveKeysOrWhy(state);
    return typeof opened === "string" ? null : opened;
}

/**
 * An unsigned root, proved and signed ("proved"), replaced by a new signed
 * root because nothing is under it (the new key), or neither. "retry" when
 * the server refused the replacement because the root changed meanwhile.
 */
async function adoptUnsignedRoot(input: {
    userId: string;
    dkVersion: number;
    driveKey: Uint8Array;
    rootKey: Uint8Array;
    rootEnvelope: Uint8Array;
    hpkePublicKey: Uint8Array;
    signPublicKeys: ReadonlyArray<Uint8Array>;
    generations: ReadonlyArray<Generation>;
}): Promise<"proved" | "retry" | "unverified" | Uint8Array> {
    const binding = { userId: input.userId, dkVersion: input.dkVersion };
    const { privateKey: signingKey } = await driveKeys.driveSigningKeyPair(input.driveKey);
    const sign = async () => {
        const rootSignature = await driveKeys.signRootEnvelope(signingKey, binding, input.rootEnvelope);
        // Best effort: proved here either way, and the next open proves it again if this did not land.
        await post<{ signed: true }>({ op: "sign-root", dkVersion: input.dkVersion, rootSignature: toText(rootSignature) });
        return "proved" as const;
    };
    // A rotation carries the root over: the generation it replaced signed that same root.
    if (await carriedOver(input.userId, input.rootKey, input.generations)) return sign();
    const listed = await post<{ nodes: NodeView[]; next: string | null }>({ op: "nodes", parentId: ROOT_NODE_ID });
    if (!listed.data) return "unverified";
    if (listed.data.nodes.length === 0) {
        const fresh = driveKeys.generateFolderKey();
        try {
            const rootEnvelope = await driveKeys.sealFolderKeyTo(input.hpkePublicKey, fresh, "root", {
                nodeId: ROOT_NODE_ID,
                recipientId: input.userId,
                keyVersion: input.dkVersion
            });
            const rootSignature = await driveKeys.signRootEnvelope(signingKey, binding, rootEnvelope);
            const answer = await post<{ replaced: true }>({
                op: "replace-root",
                dkVersion: input.dkVersion,
                rootEnvelope: toText(rootEnvelope),
                rootSignature: toText(rootSignature)
            });
            if (answer.data) return fresh;
            fresh.fill(0);
            return answer.status === 409 ? "retry" : "unverified";
        } catch {
            fresh.fill(0);
            return "unverified";
        }
    }
    for (const node of listed.data.nodes) if (await provesRoot(input.rootKey, node, input.signPublicKeys)) return sign();
    return "unverified";
}

/**
 * Whether `rootKey` is the root of a replaced generation whose envelope that
 * generation signed. The generation's key is reached from the current one
 * (`previousGenerations`), so its signing key is the account's own.
 */
async function carriedOver(userId: string, rootKey: Uint8Array, generations: ReadonlyArray<Generation>): Promise<boolean> {
    for (const generation of generations) {
        if (!generation.rootSignature) continue;
        const binding = { userId, dkVersion: generation.dkVersion };
        if (!(await driveKeys.verifyRootEnvelope(generation.signPublicKey, generation.rootSignature, binding, generation.rootEnvelope))) continue;
        try {
            const { privateKey } = await driveKeys.driveHpkeKeyPair(generation.driveKey);
            const opened = await driveKeys.openFolderKeyFrom(privateKey, generation.rootEnvelope, "root", {
                nodeId: ROOT_NODE_ID,
                recipientId: userId,
                keyVersion: generation.dkVersion
            });
            const same = sameBytes(opened, rootKey);
            opened.fill(0);
            if (same) return true;
        } catch {
            // Not this generation's; the next older one may be.
        }
    }
    return false;
}

/**
 * Whether `node`, directly under the root, proves `rootKey`: its record is
 * signed by one of the account's Drive signing keys and the key it wraps opens
 * under `rootKey`. Only the account's own device could have made such a
 * record, and the signed wrap opens under no other key.
 */
async function provesRoot(rootKey: Uint8Array, node: NodeView, signPublicKeys: ReadonlyArray<Uint8Array>): Promise<boolean> {
    if (node.parentId !== ROOT_NODE_ID) return false;
    try {
        const wrapped = fromText(node.wrappedKey);
        const signature = fromText(node.signature);
        if (node.kind === "folder") {
            if (!(await signedByAny(signPublicKeys, signature, "folder", folderRecord(node, wrapped)))) return false;
            const key = await driveKeys.unwrapFolderKey(rootKey, wrapped, { nodeId: node.id, parentId: ROOT_NODE_ID, keyVersion: node.keyVersion });
            key.fill(0);
            return true;
        }
        if (!node.versionId) return false;
        const metadata = await driveKeys.openMetadata(rootKey, node.id, fromText(node.metadata));
        const manifest = typeof metadata.manifest === "string" ? fromText(metadata.manifest) : null;
        if (!manifest || manifest.length !== 32 || typeof metadata.size !== "number") return false;
        const version = versionRecord({ id: node.id, versionId: node.versionId }, metadata.size, manifest, wrapped);
        if (!(await signedByAny(signPublicKeys, signature, "version", version))) return false;
        const key = await driveKeys.unwrapContentKey(rootKey, wrapped, { nodeId: node.id, versionId: node.versionId, keyVersion: node.keyVersion });
        key.fill(0);
        return true;
    } catch {
        return false;
    }
}

/** A Drive key generation as the rotation proposes it (`/api/e2ee/keys` `rotate-start`). */
export interface DriveGenerationProposal {
    readonly dkVersion: number;
    readonly signPublicKey: string;
    readonly hpkePublicKey: string;
    readonly envelope: string;
    readonly rootEnvelope: string;
    readonly sealedUnderNext: string;
}

/** The binding of a Drive key wrapped under the generation after it. */
const previousBinding = (userId: string, dkVersion: number) => [userId, "previous", dkVersion, dkVersion + 1];

/**
 * The Drive key's next generation for an account key rotation (VULN-0058):
 * a new DK sealed under the new account key, the root folder key sealed to
 * it, and the current DK wrapped under the new one so every record signed and
 * every key sealed before the rotation still opens. Null when this browser
 * cannot open the current DK, which refuses the rotation rather than leaving
 * Drive sealed under a generation the account no longer uses.
 *
 * The root folder key itself is carried over, not replaced: re-keying the
 * folder tree for content written after a rotation belongs to the tree layer
 * (`tree-client.ts`), see docs/drive-e2ee-proposal.md.
 */
export async function nextDriveGeneration(
    current: OpenDriveKeys,
    dkVersion: number,
    nextAccountKey: Uint8Array,
    nextAkVersion: number
): Promise<DriveGenerationProposal> {
    const nextVersion = dkVersion + 1;
    const driveKey = driveKeys.generateDriveKey();
    try {
        const published = await driveKeys.drivePublicKeys(driveKey);
        const [envelope, rootEnvelope, sealedUnderNext] = await Promise.all([
            driveKeys.sealDriveKey(nextAccountKey, driveKey, { userId: current.userId, dkVersion: nextVersion, akVersion: nextAkVersion }),
            driveKeys.sealFolderKeyTo(published.hpkePublicKey, current.rootKey, "root", { nodeId: ROOT_NODE_ID, recipientId: current.userId, keyVersion: nextVersion }),
            driveKeys.wrapKey(driveKey, current.driveKey, "drive-key", previousBinding(current.userId, dkVersion))
        ]);
        return {
            dkVersion: nextVersion,
            signPublicKey: toText(published.signPublicKey),
            hpkePublicKey: toText(published.hpkePublicKey),
            envelope: toText(envelope),
            rootEnvelope: toText(rootEnvelope),
            sealedUnderNext: toText(sealedUnderNext)
        };
    } finally {
        driveKey.fill(0);
    }
}

/** A replaced Drive key generation, opened: what records signed or sealed under it need. */
export interface PreviousDriveKey {
    readonly dkVersion: number;
    readonly driveKey: Uint8Array;
    /**
     * The generation's root key, only when it is the current, authenticated
     * root (a rotation carries the root over); null otherwise, since an older
     * root envelope carries no signature of its own to trust it by.
     */
    readonly rootKey: Uint8Array | null;
    readonly signPublicKey: Uint8Array;
}

/** A replaced generation as the walk opens it. */
interface Generation {
    readonly dkVersion: number;
    readonly driveKey: Uint8Array;
    readonly signPublicKey: Uint8Array;
    readonly hpkePublicKey: Uint8Array;
    readonly rootEnvelope: Uint8Array;
    readonly rootSignature: Uint8Array | null;
}

/**
 * The generations before `dkVersion`, newest first, each opened from the one
 * after it and checked against the public halves the server lists for it.
 * The walk stops at the first that does not prove out. The caller zeroes each
 * `driveKey`.
 */
async function previousGenerations(
    userId: string,
    driveKey: Uint8Array,
    dkVersion: number
): Promise<Generation[]> {
    if (dkVersion <= FIRST_VERSION) return [];
    const rows = (await servedGenerations().catch(() => null))?.drive ?? [];
    const found: Generation[] = [];
    let next = driveKey;
    for (let version = dkVersion - 1; version >= FIRST_VERSION; version--) {
        const row = rows.find((entry) => entry.dkVersion === version);
        if (!row) break;
        try {
            const opened = await driveKeys.unwrapKey(next, fromText(row.sealedUnderNext), "drive-key", previousBinding(userId, version));
            const listed = { signPublicKey: fromText(row.signPublicKey), hpkePublicKey: fromText(row.hpkePublicKey) };
            if (opened.length !== driveKeys.DRIVE_KEY_BYTES || !account.samePublicKeys(await driveKeys.drivePublicKeys(opened), listed)) {
                opened.fill(0);
                break;
            }
            found.push({
                dkVersion: version,
                driveKey: opened,
                ...listed,
                rootEnvelope: fromText(row.rootEnvelope),
                rootSignature: row.rootSignature ? fromText(row.rootSignature) : null
            });
            next = opened;
        } catch {
            break;
        }
    }
    return found;
}

/**
 * Every Drive key generation before the current one, newest first (see
 * `previousGenerations`). The caller zeroes `driveKey` and `rootKey` of each.
 */
export async function previousDriveKeys(current: OpenDriveKeys, dkVersion: number): Promise<PreviousDriveKey[]> {
    const generations = await previousGenerations(current.userId, current.driveKey, dkVersion);
    const found: PreviousDriveKey[] = [];
    for (const generation of generations) {
        let rootKey: Uint8Array | null = null;
        try {
            const { privateKey } = await driveKeys.driveHpkeKeyPair(generation.driveKey);
            const opened = await driveKeys.openFolderKeyFrom(privateKey, generation.rootEnvelope, "root", {
                nodeId: ROOT_NODE_ID,
                recipientId: current.userId,
                keyVersion: generation.dkVersion
            });
            if (sameBytes(opened, current.rootKey)) rootKey = opened;
            else opened.fill(0);
        } catch {
            rootKey = null;
        }
        found.push({ dkVersion: generation.dkVersion, driveKey: generation.driveKey, rootKey, signPublicKey: generation.signPublicKey });
    }
    return found;
}

export type SwitchResult = "ok" | "unavailable" | "held" | "no-drive-key" | "no-recovery-kit" | "already-on" | "not-on" | "purged" | "has-files" | "failed";

/** Turn encryption on (refused without a saved recovery kit) or off (refused once anything was purged, or while encrypted files remain). */
export async function setEncryption(on: boolean): Promise<SwitchResult> {
    const result = await post<{ state: string }>({ op: on ? "turn-on" : "turn-off" });
    if (result.data) return "ok";
    const known: ReadonlyArray<SwitchResult> = ["unavailable", "held", "no-drive-key", "no-recovery-kit", "already-on", "not-on", "purged", "has-files"];
    return known.includes(result.error as SwitchResult) ? (result.error as SwitchResult) : "failed";
}

/** A pending agent request as the approving device sees it. */
export interface PendingGrant {
    readonly id: string;
    readonly nodeId: string;
    readonly agent: "polar" | "mcp";
    readonly fromThisDevice: boolean;
    readonly publicKey: string;
    readonly ttlSeconds: number;
    readonly expiresAt: string;
}

export async function pendingGrants(): Promise<ReadonlyArray<PendingGrant>> {
    return (await post<{ grants: PendingGrant[] }>({ op: "grants" })).data?.grants ?? [];
}

/** Approve one request from this device, sealing the item's key to that grant only. */
export async function approveGrant(grant: PendingGrant, itemKey: Uint8Array): Promise<"ok" | "same-device" | "failed"> {
    if (grant.fromThisDevice) return "same-device";
    const sealedKey = await driveKeys.sealKeyToGrant(fromText(grant.publicKey), itemKey, { grantId: grant.id, nodeId: grant.nodeId });
    const result = await post<{ approved: true }>({ op: "approve-grant", grantId: grant.id, sealedKey: toText(sealedKey) });
    if (result.data) return "ok";
    return result.error === "same-device" ? "same-device" : "failed";
}

export async function endGrant(grantId: string, how: "refuse" | "revoke"): Promise<boolean> {
    return !!(await post<{ ended: true }>({ op: how === "refuse" ? "refuse-grant" : "revoke-grant", grantId })).data;
}
