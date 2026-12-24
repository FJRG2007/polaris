/**
 * "Rotate my keys", browser half (VULN-0058; server half in
 * `account-key-rotation.ts`). A browser that holds the account's current key
 * makes the next generation and moves the account onto it:
 *
 * 1. The next key is made - or taken back from this browser's own next slot,
 *    when an earlier attempt was interrupted - and kept behind a device lock
 *    of its own before anything is sent, so a crash never leaves the server
 *    holding a key no device has.
 * 2. `rotate-start` sends its public keys, the current key sealed under it
 *    and the current key's signature over the change; with a Drive key, the
 *    Drive key's next generation too.
 * 3. The password lock is sealed for the next key through the OPAQUE unlock.
 * 4. `rotate-commit` sends the next key's own signature over the change. Only
 *    then is the device lock swapped to it.
 *
 * Every step can be repeated: a start with the same key keeps what is
 * already written for it, a commit that went through answers "committed"
 * again, and a browser that committed but did not swap its lock does so the
 * next time it reaches for the key (`account-key-client.ts` `fromDevice`).
 *
 * After a rotation, other browsers of the account hold only the old key: they
 * read the account's past but not what comes after, until they open the new
 * key with the password, a passkey sealed again from a browser that has it,
 * the QR hand-over or the new recovery kit.
 */

import * as drive from "@/lib/drive/e2ee/key-client";
import type { KeysBody } from "@/lib/chat/e2ee/schemas";
import * as keys from "@/lib/chat/e2ee/account-key-client";
import * as account from "@polaris/chat-crypto/account-key";
import { fromText, toText } from "@/lib/chat/e2ee/base64url";
import { signAsAccount } from "@polaris/chat-crypto/hybrid-signature";
import * as deviceLock from "@polaris/chat-crypto/device-lock";
import * as generations from "@polaris/chat-crypto/generations";

const ROUTE = "/api/e2ee/keys";

export type RotateResult =
    /** The account is on the new key and this browser holds it. */
    | "rotated"
    /** This browser holds no copy of the account's current key. */
    | "no-key"
    /** The account opens with a password and none was given. */
    | "password-needed"
    /** The password did not prove out. */
    | "wrong-password"
    /** The account's Drive key could not be opened here, so it cannot move with the account key. */
    | "drive-locked"
    /** Too many tries in a short while. */
    | "busy"
    /** The server wants this session to confirm it is its owner first (`useStepUpGate`). */
    | "step-up"
    /** Anything else; trying again resumes where this stopped. */
    | "failed";

export interface RotationStatus {
    readonly requested: boolean;
    readonly pending: { readonly toVersion: number; readonly hasPasswordLock: boolean } | null;
}

async function post<T>(
    body: KeysBody
): Promise<{ status: number; data: T | null; error: string | null }> {
    try {
        const response = await fetch(ROUTE, {
            method: "POST",
            headers: { "content-type": "application/json" },
            credentials: "same-origin",
            body: JSON.stringify(body)
        });
        const data = (await response.json().catch(() => null)) as (T & { error?: string }) | null;
        return {
            status: response.status,
            data: response.ok ? data : null,
            error: response.ok ? null : (data?.error ?? "failed")
        };
    } catch {
        return { status: 0, data: null, error: "failed" };
    }
}

export async function rotationStatus(): Promise<RotationStatus | null> {
    return (await post<RotationStatus>({ op: "rotation-state" })).data;
}

/** `published` is the signing key the account has published for that generation: hybrid once a rotation made it so. */
async function sign(
    accountKey: Uint8Array,
    message: Uint8Array,
    published: Uint8Array
): Promise<Uint8Array> {
    return signAsAccount(accountKey, message, published);
}

/** The next generation this browser kept for `toVersion`, or a brand-new one kept now. */
async function nextKey(userId: string, toVersion: number): Promise<Uint8Array> {
    const store = keys.deviceStore();
    const slot = keys.nextGenerationSlot(userId);
    const kept = await deviceLock.openDeviceLock(store, slot).catch(() => null);
    if (kept && kept.akVersion === toVersion) return kept.accountKey;
    kept?.accountKey.fill(0);
    const made = account.generateAccountKey();
    await deviceLock.createDeviceLock(store, slot, made, toVersion);
    return made;
}

/** Rotate the account key from this browser. Never throws. */
export async function rotateAccountKey(input: { password?: string } = {}): Promise<RotateResult> {
    let current: keys.HeldKey | null = null;
    let next: Uint8Array | null = null;
    let driveOpen: drive.OpenDriveKeys | null = null;
    try {
        const state = await keys.keyState();
        if (!state?.accountKey) return "no-key";
        current = await keys.publishedDeviceKey(state);
        if (!current) return "no-key";
        const password = input.password ?? "";
        if (state.accountKey.hasPasswordLock && !password) return "password-needed";
        const fromVersion = current.akVersion;
        const toVersion = fromVersion + 1;
        next = await nextKey(state.userId, toVersion);
        // A rotation migrates the account to the hybrid (Ed25519 + ML-DSA-65) signing key.
        const nextPublic = account.hybridPublished(await account.accountPublicKeys(next));
        const statement = generations.rotationStatement({
            userId: state.userId,
            fromVersion,
            toVersion,
            next: nextPublic
        });

        let driveProposal: drive.DriveGenerationProposal | undefined;
        const driveState = await drive.driveState();
        if (driveState?.key) {
            driveOpen = await drive.openDriveKeys(driveState);
            if (!driveOpen) return "drive-locked";
            driveProposal = await drive.nextDriveGeneration(
                driveOpen,
                driveState.key.dkVersion,
                next,
                toVersion
            );
        }

        const started = await post<{ started: true }>({
            op: "rotate-start",
            fromVersion,
            toVersion,
            signPublicKey: toText(nextPublic.signPublicKey),
            hpkePublicKey: toText(nextPublic.hpkePublicKey),
            sealedUnderNext: toText(
                await generations.sealPreviousGeneration(
                    next,
                    current.accountKey,
                    state.userId,
                    fromVersion
                )
            ),
            handoverSignature: toText(
                await sign(current.accountKey, statement, fromText(state.accountKey.signPublicKey))
            ),
            ...(driveProposal ? { drive: driveProposal } : {})
        });
        if (started.status === 429) return "busy";
        if (started.error === "step-up") return "step-up";
        if (!started.data) return started.error === "drive-stale" ? "drive-locked" : "failed";

        if (state.accountKey.hasPasswordLock) {
            await keys.sealPasswordLock(password, { accountKey: next, akVersion: toVersion });
            const status = await rotationStatus();
            if (status?.pending?.toVersion !== toVersion || !status.pending.hasPasswordLock)
                return "wrong-password";
        }

        const committed = await post<{ committed: true }>({
            op: "rotate-commit",
            toVersion,
            confirmation: toText(await sign(next, statement, nextPublic.signPublicKey))
        });
        if (committed.status === 429) return "busy";
        if (!committed.data)
            return committed.error === "password-needed"
                ? "password-needed"
                : committed.error === "drive-stale"
                  ? "drive-locked"
                  : "failed";
        return (await finishOnThisBrowser()) ? "rotated" : "failed";
    } catch {
        return "failed";
    } finally {
        current?.accountKey.fill(0);
        next?.fill(0);
        driveOpen?.driveKey.fill(0);
        driveOpen?.rootKey.fill(0);
    }
}

/**
 * Swap this browser's device lock to the generation the account now
 * publishes, from its next slot. True when this browser holds the published
 * key afterwards, whether or not there was anything to swap.
 */
export async function finishOnThisBrowser(): Promise<boolean> {
    const state = await keys.keyState();
    if (!state?.accountKey) return false;
    const held = await keys.publishedDeviceKey(state);
    held?.accountKey.fill(0);
    return held !== null;
}
