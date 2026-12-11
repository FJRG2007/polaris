/**
 * The Drive key, browser half (docs/drive-e2ee-proposal.md 3.2, 3.13).
 *
 * - `setUpDriveKey` makes the account's Drive key from the account key this
 *   browser holds: DK sealed under AK, the root folder key sealed to DK, and
 *   DK's public halves published. Publishing a key turns nothing on.
 * - `openDriveKeys` opens DK and the root key on a browser that holds AK, and
 *   only when DK is the key the account published.
 * - `approveGrant` seals one item's key to an agent's grant, from this device.
 *
 * Neither key leaves this tab; the server only ever sees envelopes.
 */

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
    } | null;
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
        const [envelope, rootEnvelope] = await Promise.all([
            driveKeys.sealDriveKey(held.accountKey, driveKey, binding),
            driveKeys.sealFolderKeyTo(published.hpkePublicKey, rootKey, "root", { nodeId: ROOT_NODE_ID, recipientId: held.userId, keyVersion: FIRST_VERSION })
        ]);
        const result = await post<{ created: true }>({
            op: "create-drive-key",
            dkVersion: FIRST_VERSION,
            akVersion: held.akVersion,
            signPublicKey: toText(published.signPublicKey),
            hpkePublicKey: toText(published.hpkePublicKey),
            envelope: toText(envelope),
            rootEnvelope: toText(rootEnvelope)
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
}

/**
 * DK and the root key, opened with the account key this browser holds. The
 * opened DK must derive the published public halves, so an envelope swapped by
 * the server (sealed under a key it chose) is refused rather than trusted.
 */
export async function openDriveKeys(state?: DriveState | null): Promise<OpenDriveKeys | null> {
    const current = state ?? (await driveState());
    if (!current?.key) return null;
    const held = await heldAccountKey();
    if (!held) return null;
    try {
        if (held.akVersion !== current.key.akVersion) return null;
        const driveKey = await driveKeys.openDriveKey(held.accountKey, fromText(current.key.envelope), {
            userId: held.userId,
            dkVersion: current.key.dkVersion,
            akVersion: current.key.akVersion
        });
        const derived = await driveKeys.drivePublicKeys(driveKey);
        const published = { signPublicKey: fromText(current.key.signPublicKey), hpkePublicKey: fromText(current.key.hpkePublicKey) };
        if (!account.samePublicKeys(derived, published)) {
            driveKey.fill(0);
            return null;
        }
        const { privateKey } = await driveKeys.driveHpkeKeyPair(driveKey);
        const rootKey = await driveKeys.openFolderKeyFrom(privateKey, fromText(current.key.rootEnvelope), "root", {
            nodeId: ROOT_NODE_ID,
            recipientId: held.userId,
            keyVersion: current.key.dkVersion
        });
        return { userId: held.userId, driveKey, rootKey };
    } catch {
        return null;
    } finally {
        held.accountKey.fill(0);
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
    readonly rootKey: Uint8Array;
    readonly signPublicKey: Uint8Array;
}

/**
 * Every Drive key generation before the current one, newest first, each
 * opened from the one after it and checked against the public halves the
 * server lists for it. The walk stops at the first that does not prove out.
 * The caller zeroes `driveKey` and `rootKey` of each.
 */
export async function previousDriveKeys(current: OpenDriveKeys, dkVersion: number): Promise<PreviousDriveKey[]> {
    if (dkVersion <= FIRST_VERSION) return [];
    const rows = (await servedGenerations())?.drive ?? [];
    const found: PreviousDriveKey[] = [];
    let next = current.driveKey;
    for (let version = dkVersion - 1; version >= FIRST_VERSION; version--) {
        const row = rows.find((entry) => entry.dkVersion === version);
        if (!row) break;
        try {
            const driveKey = await driveKeys.unwrapKey(next, fromText(row.sealedUnderNext), "drive-key", previousBinding(current.userId, version));
            const derived = await driveKeys.drivePublicKeys(driveKey);
            const listed = { signPublicKey: fromText(row.signPublicKey), hpkePublicKey: fromText(row.hpkePublicKey) };
            if (driveKey.length !== driveKeys.DRIVE_KEY_BYTES || !account.samePublicKeys(derived, listed)) {
                driveKey.fill(0);
                break;
            }
            const { privateKey } = await driveKeys.driveHpkeKeyPair(driveKey);
            const rootKey = await driveKeys.openFolderKeyFrom(privateKey, fromText(row.rootEnvelope), "root", { nodeId: ROOT_NODE_ID, recipientId: current.userId, keyVersion: version });
            found.push({ dkVersion: version, driveKey, rootKey, signPublicKey: listed.signPublicKey });
            next = driveKey;
        } catch {
            break;
        }
    }
    return found;
}

export type SwitchResult = "ok" | "unavailable" | "held" | "no-drive-key" | "no-recovery-kit" | "already-on" | "not-on" | "purged" | "failed";

/** Turn encryption on (refused without a saved recovery kit) or off (refused once anything was purged). */
export async function setEncryption(on: boolean): Promise<SwitchResult> {
    const result = await post<{ state: string }>({ op: on ? "turn-on" : "turn-off" });
    if (result.data) return "ok";
    const known: ReadonlyArray<SwitchResult> = ["unavailable", "held", "no-drive-key", "no-recovery-kit", "already-on", "not-on", "purged"];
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
