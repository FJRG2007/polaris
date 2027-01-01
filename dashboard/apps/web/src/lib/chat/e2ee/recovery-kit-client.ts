/**
 * The personal recovery kit, browser half (chat-crypto `recovery-code`): the
 * only way back into this account's key once every device that held it is
 * gone. There is no organization or administrator recovery: nobody but a
 * conversation's participants can ever read it (docs/chat-e2ee-mls.md,
 * "Recovery").
 *
 * - `createKit` makes a new code from the key this browser holds, stores the
 *   key sealed under it, and hands the code back once. Making another replaces
 *   the stored envelope, so the previous code opens nothing.
 * - `restoreWithCode` opens that envelope with a typed or scanned code on a
 *   browser that holds no key, and keeps the key only when it is the one the
 *   account published and logged (`adoptRecoveredKey`).
 *
 * The code never leaves this tab; the server only ever sees the envelope.
 */

import type { KeysBody } from "./schemas";
import { fromText, toText } from "./base64url";
import * as account from "@polaris/chat-crypto/account-key";
import * as deviceLock from "@polaris/chat-crypto/device-lock";
import * as recoveryCode from "@polaris/chat-crypto/recovery-code";
import { adoptRecoveredKey, deviceStore, keyState, publishedKeyVerifier, setUpAccountKey } from "./account-key-client";

const ROUTE = "/api/e2ee/keys";
const PROMPTED_KEY = "polaris.e2ee.recovery-kit-prompted";

/**
 * Which locks besides this browser can open the account key: the password
 * (an account on OPAQUE with a password lock), a passkey at the current
 * version, and whether the account is on OPAQUE at all, which sealing a
 * password lock needs.
 */
export interface KitLocks {
    readonly password: boolean;
    readonly passkey: boolean;
    readonly adopted: boolean;
}

export type KitStatus =
    /** The account has no key yet, or sealed chat is not served here. */
    | { kind: "none" }
    /** This browser holds the key; `saved` says whether a kit exists for it. */
    | { kind: "held"; userId: string; email: string | null; saved: boolean; locks: KitLocks }
    /** The account has a key this browser does not hold: the restore form. */
    | { kind: "missing"; userId: string; email: string | null; saved: boolean; locks: KitLocks };

export type RestoreResult = "restored" | "invalid" | "wrong" | "no-kit" | "failed";

async function post<T>(body: KeysBody): Promise<T | null> {
    try {
        const response = await fetch(ROUTE, {
            method: "POST",
            headers: { "content-type": "application/json" },
            credentials: "same-origin",
            body: JSON.stringify(body)
        });
        return response.ok ? ((await response.json()) as T) : null;
    } catch {
        return null;
    }
}

/** The account key this browser holds, only while it is the published one. */
async function heldKey(userId: string, akVersion: number): Promise<Uint8Array | null> {
    const held = await deviceLock.openDeviceLock(deviceStore(), userId).catch(() => null);
    if (!held) return null;
    if (held.akVersion === akVersion && (await publishedKeyVerifier().verify(userId, akVersion, await account.accountPublicKeys(held.accountKey))))
        return held.accountKey;
    held.accountKey.fill(0);
    return null;
}

/**
 * Where this account and this browser stand. Never throws. With `setUp`, an
 * account that has no key yet gets its first one here, as a sign-in or the
 * safety number would make it, so the kit (and Drive encryption, which needs
 * one) is never a card that is simply missing for a new account.
 */
export async function kitStatus({ setUp = false }: { setUp?: boolean } = {}): Promise<KitStatus> {
    try {
        let state = await keyState();
        if (state && !state.accountKey && setUp && (await setUpAccountKey())) state = await keyState();
        if (!state?.accountKey) return { kind: "none" };
        const saved = (state.accountKey as { hasRecoveryCode?: boolean }).hasRecoveryCode === true;
        // A store that does not answer (iOS drops it in the background) is not "no key here": say nothing.
        await deviceStore().read(state.userId);
        const held = await deviceLock.openDeviceLock(deviceStore(), state.userId).catch(() => null);
        // Held means the key the account published, as the sealed device decides it (`fromDevice`): a copy at
        // the current version that is not the published key opens nothing, and calling it held hid the
        // missing-key line on a device whose rows said the key was missing (BUG-0295).
        let holds = false;
        try {
            holds =
                held?.akVersion === state.accountKey.akVersion &&
                (await publishedKeyVerifier().verify(state.userId, held.akVersion, await account.accountPublicKeys(held.accountKey)));
        } catch {
            holds = false;
        }
        held?.accountKey.fill(0);
        const { akVersion, hasPasswordLock, passkeyLocks } = state.accountKey;
        const locks: KitLocks = {
            password: hasPasswordLock === true,
            passkey: (passkeyLocks ?? []).some((lock) => lock.akVersion === akVersion),
            adopted: state.adopted === true
        };
        return { kind: holds ? "held" : "missing", userId: state.userId, email: state.identity?.email ?? null, saved, locks };
    } catch {
        return { kind: "none" };
    }
}

/** A new recovery code, with the key sealed under it stored; null when this browser cannot. */
export async function createKit(): Promise<string | null> {
    const state = await keyState();
    if (!state?.accountKey) return null;
    const { akVersion } = state.accountKey;
    const accountKey = await heldKey(state.userId, akVersion);
    if (!accountKey) return null;
    try {
        const code = recoveryCode.generateRecoveryCode();
        const envelope = await recoveryCode.sealWithRecoveryCode(accountKey, code, state.userId, akVersion);
        const stored = await post<{ stored: boolean }>({ op: "put-recovery-code", akVersion, envelope: toText(envelope) });
        return stored?.stored === true ? code : null;
    } finally {
        accountKey.fill(0);
    }
}

/** Bring the account key back onto this browser from the recovery code alone. */
export async function restoreWithCode(typed: string): Promise<RestoreResult> {
    const code = recoveryCode.normalizeRecoveryCode(typed);
    if (!code) return "invalid";
    const state = await keyState();
    if (!state?.accountKey) return "failed";
    const answer = await post<{ lock: { akVersion: number; envelope: string } | null }>({ op: "recovery-code-envelope" });
    if (!answer) return "failed";
    if (!answer.lock || answer.lock.akVersion !== state.accountKey.akVersion) return "no-kit";
    let accountKey: Uint8Array;
    try {
        accountKey = await recoveryCode.openWithRecoveryCode(fromText(answer.lock.envelope), code, state.userId, answer.lock.akVersion);
    } catch {
        return "wrong";
    }
    try {
        return (await adoptRecoveredKey(state.userId, accountKey, answer.lock.akVersion)) ? "restored" : "failed";
    } finally {
        accountKey.fill(0);
    }
}

/** Whether the once-only "save your kit" prompt was already shown to this account here. */
export function wasPrompted(userId: string): boolean {
    try {
        return window.localStorage.getItem(`${PROMPTED_KEY}:${userId}`) === "1";
    } catch {
        return false;
    }
}

export function markPrompted(userId: string): void {
    try {
        window.localStorage.setItem(`${PROMPTED_KEY}:${userId}`, "1");
    } catch {
        // Storage off: the prompt may show again, which loses nothing.
    }
}
