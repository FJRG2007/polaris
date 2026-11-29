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
import { deviceStore, keyState, publishedKeyVerifier } from "@/lib/chat/e2ee/account-key-client";

const ROUTE = "/api/drive/e2ee";
/** The first Drive key version of an account. Rotation is a later phase. */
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
