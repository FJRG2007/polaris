/**
 * The browser half of the account key's life after a sign-in (docs/chat-e2ee-
 * phase1.md): create `AK` for an account that has none, open it from whichever
 * lock the sign-in produced, keep it behind this browser's device lock, and
 * seal the locks that are missing or stale - the passkey PRF lock after a
 * passkey sign-in, the password lock after a password sign-in (which is also
 * what re-seals it after a password reset).
 *
 * Only ever loaded by screens the server rendered with the internal flag on.
 * Nothing here can fail a sign-in or show anything: every function swallows
 * its failures and returns false/null, and the account simply has one lock
 * fewer until the next sign-in tries again.
 *
 * Every `AK` this module obtains - from a lock, from the device store, from a
 * QR approval - is checked against the account's published public keys before
 * it is kept or sealed under another lock, so a stale device copy or an
 * envelope the server swapped never spreads.
 */

import * as qr from "@polaris/chat-crypto/qr-approval";
import {
    signAsAccount,
    signingKeyFormat,
    verifyAsAccount
} from "@polaris/chat-crypto/hybrid-signature";
import { fromText, toText } from "@/lib/chat/e2ee/base64url";
import type { KeysBody } from "@/lib/chat/e2ee/schemas";
import * as account from "@polaris/chat-crypto/account-key";
import * as generations from "@polaris/chat-crypto/generations";
import * as deviceLock from "@polaris/chat-crypto/device-lock";
import * as passkeyLock from "@polaris/chat-crypto/passkey-lock";
import { LOCK_ENVELOPE_BYTES } from "@polaris/chat-crypto/locks";
import type * as passwordLock from "@polaris/chat-crypto/password-lock";
import * as safety from "@polaris/chat-crypto/safety-number";
import * as peerKeys from "@/lib/chat/e2ee/peer-keys";
import * as keyLog from "@/lib/chat/e2ee/key-log-client";
import * as passwordWorker from "@/lib/chat/e2ee/password-worker-client";
import { platformSealedStore } from "@polaris/chat-crypto/platform-store";
import { platformKeyWrap } from "@/lib/chat/e2ee/platform-key-wrap";

/**
 * The password lock, loaded the first time a password opens or seals the key.
 * It carries the OPAQUE library (~400 KiB minified), and this module is in the
 * graph of every conversation screen, which needs none of it to open: a static
 * import put it in the JavaScript a phone downloads and parses before the first
 * message is drawn (BUG-0238).
 */
function openPasswordLock(): Promise<typeof import("@polaris/chat-crypto/password-lock")> {
    return import("@polaris/chat-crypto/password-lock");
}

/**
 * Fetch the password lock now, for a sign-in that is about to open or seal the
 * key with it. That work runs in the background after the sign-in, on a page
 * that is about to move on, and leaving the move to fetch it cut the work off:
 * a new device signed in with the password and never received the key. Fetched
 * while the password is stretched instead, it is ready by the time the key
 * needs it. Never throws.
 */
export function preloadPasswordLock(): void {
    void openPasswordLock().catch(() => undefined);
}

const ROUTE = "/api/e2ee/keys";
/** The first key version of an account; rotation moves it on (`key-rotation-client.ts`). */
const FIRST_VERSION = 1;

/** What `/api/e2ee/keys` answers to `state`. */
export interface KeyState {
    readonly userId: string;
    readonly accountKey: {
        readonly akVersion: number;
        readonly signPublicKey: string;
        readonly hpkePublicKey: string;
        readonly hasPasswordLock: boolean;
        readonly passkeyLocks: ReadonlyArray<{
            lockId: string;
            akVersion: number;
            envelope: string;
        }>;
    } | null;
    readonly adopted: boolean;
    /** Absent from a host that predates the password flows over OPAQUE. */
    readonly identity?: { readonly name: string | null; readonly email: string | null };
}

export interface HeldKey {
    readonly accountKey: Uint8Array;
    readonly akVersion: number;
    readonly published?: deviceLock.PublishedFormat;
}

/** One replaced generation as `/api/e2ee/keys` answers `generations`. */
export interface ServedGeneration {
    readonly akVersion: number;
    readonly signPublicKey: string;
    readonly hpkePublicKey: string;
    readonly sealedUnderNext: string;
    readonly handoverSignature: string;
}

/** One replaced Drive key generation as `generations` answers it. */
export interface ServedDriveGeneration {
    readonly dkVersion: number;
    readonly signPublicKey: string;
    readonly hpkePublicKey: string;
    readonly rootEnvelope: string;
    /** The generation's signature over its root envelope; null or absent where it had none. */
    readonly rootSignature?: string | null;
    readonly sealedUnderNext: string;
}

export async function servedGenerations(): Promise<{
    account: ServedGeneration[];
    drive: ServedDriveGeneration[];
} | null> {
    return (
        await post<{ account: ServedGeneration[]; drive: ServedDriveGeneration[] }>({
            op: "generations"
        })
    ).data;
}

/**
 * Every generation before `held`, newest first, each opened from the one after
 * it (VULN-0058). A generation that does not open, or opens to keys other than
 * the ones the server lists for it, ends the walk: what is returned is only
 * what the chain proves. The caller zeroes every `accountKey`.
 */
export async function previousAccountKeys(
    userId: string,
    held: HeldKey,
    served?: ServedGeneration[]
): Promise<HeldKey[]> {
    if (held.akVersion <= FIRST_VERSION) return [];
    const rows = served ?? (await servedGenerations())?.account ?? [];
    const found: HeldKey[] = [];
    let next = held;
    for (let version = held.akVersion - 1; version >= FIRST_VERSION; version--) {
        const row = rows.find((entry) => entry.akVersion === version);
        if (!row) break;
        try {
            const accountKey = await generations.openPreviousGeneration(
                next.accountKey,
                fromText(row.sealedUnderNext),
                userId,
                version
            );
            const keys = await account.accountPublicKeys(accountKey);
            if (
                !account.samePublicKeys(keys, {
                    signPublicKey: fromText(row.signPublicKey),
                    hpkePublicKey: fromText(row.hpkePublicKey)
                })
            ) {
                accountKey.fill(0);
                break;
            }
            next = { accountKey, akVersion: version };
            found.push(next);
        } catch {
            break;
        }
    }
    return found;
}

/**
 * The generations after `held` that the hand-over signatures prove: each one
 * signed by the generation before it, starting from the key this browser
 * holds. A browser left on an older generation by a rotation on another device
 * tells that from a key somebody substituted.
 */
async function signedSuccessors(
    state: KeyState,
    held: {
        akVersion: number;
        signPublicKey: Uint8Array;
        hybridSignPublicKey?: Uint8Array;
        published?: deviceLock.PublishedFormat;
    }
): Promise<Map<number, account.AccountPublicKeys>> {
    const proved = new Map<number, account.AccountPublicKeys>();
    const current = publishedOf(state);
    const currentVersion = state.accountKey?.akVersion ?? 0;
    if (!current || currentVersion <= held.akVersion) return proved;
    const rows = (await servedGenerations())?.account ?? [];
    // The first hand-over is checked in the format the held generation was published in: one
    // published hybrid is proved by both signatures only, never by the Ed25519 half alone. A
    // record with no note predates hybrid keys, or never saw its generation published.
    let signers =
        held.published === "ed25519" || !held.hybridSignPublicKey
            ? [held.signPublicKey]
            : held.published === "hybrid"
              ? [held.hybridSignPublicKey]
              : [held.signPublicKey, held.hybridSignPublicKey];
    for (let version = held.akVersion; version < currentVersion; version++) {
        const row = rows.find((entry) => entry.akVersion === version);
        const nextRow = rows.find((entry) => entry.akVersion === version + 1);
        const next =
            version + 1 === currentVersion
                ? current
                : nextRow
                  ? {
                        signPublicKey: fromText(nextRow.signPublicKey),
                        hpkePublicKey: fromText(nextRow.hpkePublicKey)
                    }
                  : null;
        if (!row || !next) break;
        const statement = generations.rotationStatement({
            userId: state.userId,
            fromVersion: version,
            toVersion: version + 1,
            next
        });
        const signature = fromText(row.handoverSignature);
        let signed = false;
        for (const signer of signers) {
            if (
                await verifyAsAccount(
                    new Uint8Array(signer),
                    new Uint8Array(statement),
                    new Uint8Array(signature)
                )
            ) {
                signed = true;
                break;
            }
        }
        if (!signed) break;
        proved.set(version + 1, next);
        signers = [next.signPublicKey];
    }
    return proved;
}

async function post<T>(body: KeysBody): Promise<{ status: number; data: T | null }> {
    try {
        const response = await fetch(ROUTE, {
            method: "POST",
            headers: { "content-type": "application/json" },
            credentials: "same-origin",
            body: JSON.stringify(body)
        });
        return {
            status: response.status,
            data: response.ok ? ((await response.json()) as T) : null
        };
    } catch {
        return { status: 0, data: null };
    }
}

export async function keyState(): Promise<KeyState | null> {
    return (await post<KeyState>({ op: "state" })).data;
}

function publishedOf(state: KeyState): account.AccountPublicKeys | null {
    if (!state.accountKey) return null;
    return {
        signPublicKey: fromText(state.accountKey.signPublicKey),
        hpkePublicKey: fromText(state.accountKey.hpkePublicKey)
    };
}

/** Whether `held` is the key the account published, at the published version. */
async function isPublished(state: KeyState, held: HeldKey): Promise<boolean> {
    const published = publishedOf(state);
    if (!published || state.accountKey?.akVersion !== held.akVersion) return false;
    return account.samePublicKeys(published, await account.accountPublicKeys(held.accountKey));
}

/**
 * The `AccountKeyVerifier`: the account's keys as the server publishes them,
 * read with the session the sign-in just issued, and - since the key log
 * (design 4.6, `key-log-client.ts`) - the same key at the same version in the
 * log, under a signed head consistent with the last one this browser saw. A
 * server that publishes a key it forged has to log it too, where the account's
 * own browsers find it (`ownKeyAlarm`). A log that cannot be asked fails the
 * check: the QR hand-over is retried, never completed on the server's word.
 */
export function publishedKeyVerifier(): account.AccountKeyVerifier {
    return {
        async verify(userId, akVersion, keys) {
            const state = await keyState();
            const published = state ? publishedOf(state) : null;
            if (!state || !published || state.userId !== userId) return false;
            if (
                state.accountKey?.akVersion !== akVersion ||
                !account.samePublicKeys(published, keys)
            )
                return false;
            const logged = await keyLog.askLog(userId, { op: "proofs", userIds: [userId] });
            return (
                logged.kind === "verified" &&
                keyLog.entryMatches(
                    logged.entries.find((e) => e.userId === userId),
                    akVersion,
                    keys
                )
            );
        }
    };
}

/**
 * Own-entry monitoring (design 4.6): the keys the log holds for this account
 * that this browser's own copy of the account key did not make - what a server
 * hands out when it substitutes this account's key for somebody else. Empty
 * when all is well, null when there is nothing to compare with (no copy on
 * this browser) or the log could not be asked.
 */
export async function ownKeyAlarm(): Promise<{
    ownId: string;
    foreign: ReadonlyArray<keyLog.VerifiedEntry>;
} | null> {
    const state = await keyState();
    if (!state?.accountKey) return null;
    let held: HeldKey | null = null;
    try {
        // The device copy as it is, not only when it matches what is published: a published key
        // that differs from it is exactly what this looks for.
        held = await deviceLock.openDeviceLock(deviceStore(), state.userId);
        if (!held) return null;
        const mine = await account.accountPublicKeys(held.accountKey);
        const foreign = await keyLog.foreignOwnEntries(state.userId, {
            akVersion: held.akVersion,
            ...mine
        });
        if (!foreign) return null;
        // A newer generation this browser's own key signed over to is a rotation, not a substitute.
        const successors = foreign.length
            ? await signedSuccessors(state, {
                  akVersion: held.akVersion,
                  signPublicKey: mine.signPublicKey,
                  hybridSignPublicKey: mine.hybridSignPublicKey,
                  published: held.published
              })
            : new Map();
        const unexplained = foreign.filter((entry) => {
            const signed =
                entry.userId === state.userId ? successors.get(entry.akVersion) : undefined;
            return !signed || !keyLog.entryMatches(entry, entry.akVersion, signed);
        });
        return { ownId: state.userId, foreign: unexplained };
    } catch {
        return null;
    } finally {
        held?.accountKey.fill(0);
    }
}

/** A conversation's safety number with one other person, or why there is none. */
export type PairSafety =
    /** `ownId` and `peerFingerprint` are what the browser's key memory (`peer-keys.ts`) is keyed on. */
    | {
          readonly kind: "ready";
          readonly digits: string;
          readonly ownId: string;
          readonly peerFingerprint: string;
      }
    /** The other person has no account key yet: nothing has been sealed to them. */
    | { readonly kind: "no-key" }
    /** The key the server handed out is not the one its own key log vouches for. */
    | { readonly kind: "unlogged" }
    /** This account has published no key yet - it was never set up from a browser - so there is no half of its own. */
    | { readonly kind: "own-no-key" }
    /** Not worked out right now, and why (`SafetyTrouble`); absent from a caller that cannot tell. */
    | { readonly kind: "unavailable"; readonly reason?: SafetyTrouble };

/**
 * Why a safety number could not be worked out: `off` the server serves no
 * sealed chat or key log (404), `update-app` this Polaris app is too old for
 * sealed chat (426), `busy` too many asks in a short while (429), `failed`
 * anything else - the network, a server error - which a retry may end.
 */
export type SafetyTrouble = "off" | "update-app" | "busy" | "failed";

/** The trouble an HTTP status means; 0 is a request that never got an answer. */
export function troubleOf(status: number | undefined): SafetyTrouble {
    if (status === 404) return "off";
    if (status === 426) return "update-app";
    if (status === 429) return "busy";
    return "failed";
}

const unavailable = (status?: number): PairSafety => ({
    kind: "unavailable",
    reason: troubleOf(status)
});

/**
 * The safety number (design 4.6) between this account and `peerId`, from the
 * keys the server publishes for both - which is the point: compared with the
 * one on the other person's screen, a key the server substituted on either
 * side shows as a different number. The peer's key is recorded in this
 * browser's key memory on the way, so a change shows in the conversation.
 */
export async function pairSafetyNumber(channelId: string, peerId: string): Promise<PairSafety> {
    const asked = await post<KeyState>({ op: "state" });
    const state = asked.data;
    if (!state) return unavailable(asked.status);
    // An account that never got a key (no sign-in since sealed chat came) has no half of its own
    // to put in the number: that is set up from here (`setUpAccountKey`), never ended by a retry.
    const mine = publishedOf(state);
    if (!mine) return { kind: "own-no-key" };
    try {
        // Twice at most: a key the peer rotated between the two asks differs from the log's latest once, not again.
        for (let attempt = 0; ; attempt++) {
            const served = await peerKeys.fetchPeerKeys(channelId, peerId);
            const theirs = served.pair;
            if (!theirs) return unavailable(served.status);
            if (theirs === "none") return { kind: "no-key" };
            const peerKeysBytes = {
                signPublicKey: fromText(theirs.signPublicKey),
                hpkePublicKey: fromText(theirs.hpkePublicKey)
            };
            const logged = await keyLog.askLog(state.userId, {
                op: "proofs",
                channelId,
                userIds: [peerId]
            });
            if (logged.kind === "unavailable") return unavailable(logged.status);
            if (logged.kind === "failed") return { kind: "unlogged" };
            if (
                !keyLog.entryMatches(
                    logged.entries.find((e) => e.userId === peerId),
                    null,
                    peerKeysBytes
                )
            ) {
                if (attempt === 0) continue;
                return { kind: "unlogged" };
            }
            return await readyPair(state.userId, mine, peerId, theirs, peerKeysBytes);
        }
    } catch {
        return unavailable();
    }
}

/**
 * This account's first key, made in this browser as a sign-in would make it
 * (`reachableKey`) and kept behind its device lock; the password lock is
 * sealed from this copy at the next password sign-in. For a signed-in account
 * that never got one. True once the account has a key, whoever made it.
 */
export async function setUpAccountKey(): Promise<boolean> {
    let held: HeldKey | null = null;
    try {
        const state = await keyState();
        if (!state) return false;
        if (state.accountKey) return true;
        held = await reachableKey(state);
        // Refused only because another browser made one first: the account has a key either way.
        return held !== null || Boolean((await keyState())?.accountKey);
    } catch {
        return false;
    } finally {
        held?.accountKey.fill(0);
    }
}

async function readyPair(
    ownId: string,
    mine: { signPublicKey: Uint8Array; hpkePublicKey: Uint8Array },
    peerId: string,
    theirs: { signPublicKey: string; hpkePublicKey: string },
    peerKeysBytes: { signPublicKey: Uint8Array; hpkePublicKey: Uint8Array }
): Promise<PairSafety> {
    const digits = await safety.safetyNumber(
        { userId: ownId, keys: mine },
        { userId: peerId, keys: peerKeysBytes }
    );
    const peerFingerprint = await peerKeys.keyFingerprint(
        theirs.signPublicKey,
        theirs.hpkePublicKey
    );
    peerKeys.updateBook(ownId, (book) =>
        peerKeys.observePeer(book, peerId, peerFingerprint, Date.now())
    );
    return { kind: "ready", digits, ownId, peerFingerprint };
}

/**
 * This device's lock store: IndexedDB, with the envelope sealed by the
 * operating system's key store when a Polaris app offers one.
 */
export function deviceStore(): deviceLock.DeviceLockStore {
    const inner = deviceLock.indexedDbDeviceLockStore();
    const wrap = platformKeyWrap();
    return wrap ? platformSealedStore(inner, wrap) : inner;
}

/**
 * The account key's HPKE pair from this browser's own lock, for the MLS
 * device to seal and open history keys with; null when this browser holds no
 * copy of the account's published key. The key itself is not kept.
 */
export async function deviceAccountHpke(): Promise<{
    hpkePublicKey: Uint8Array;
    hpkePrivateKey: CryptoKey;
    previousPrivateKeys: CryptoKey[];
} | null> {
    const state = await keyState();
    const held = state ? await fromDevice(state) : null;
    if (!state || !held) return null;
    // History keys sealed before a rotation open with the generation they were sealed to.
    const previous = await previousAccountKeys(state.userId, held).catch((): HeldKey[] => []);
    try {
        const [published, pair, older] = await Promise.all([
            account.accountPublicKeys(held.accountKey),
            account.accountHpkeKeyPair(held.accountKey),
            Promise.all(
                previous.map((generation) => account.accountHpkeKeyPair(generation.accountKey))
            )
        ]);
        return {
            hpkePublicKey: published.hpkePublicKey,
            hpkePrivateKey: pair.privateKey,
            previousPrivateKeys: older.map((entry) => entry.privateKey)
        };
    } finally {
        held.accountKey.fill(0);
        for (const generation of previous) generation.accountKey.fill(0);
    }
}

/**
 * `bytes` signed with the account's own signing key from this browser's lock
 * (a space's moderation rules, `space-moderation-client.ts`); null when this
 * browser holds no copy of the published key. The key itself is not kept.
 */
export async function signWithAccountKey(
    bytes: Uint8Array
): Promise<{ userId: string; akVersion: number; signature: Uint8Array } | null> {
    const state = await keyState();
    const held = state ? await fromDevice(state) : null;
    if (!state || !held) return null;
    try {
        // Hybrid once the account's published key for this generation is (a rotation made it so).
        const signature = await signAsAccount(
            held.accountKey,
            new Uint8Array(bytes),
            state.accountKey ? fromText(state.accountKey.signPublicKey) : undefined
        );
        return { userId: state.userId, akVersion: held.akVersion, signature };
    } finally {
        held.accountKey.fill(0);
    }
}

/** The format the server publishes `held`'s generation in now; undefined once it is not the current one. */
function publishedFormat(
    state: KeyState | null,
    held: HeldKey
): deviceLock.PublishedFormat | undefined {
    if (!state?.accountKey || state.accountKey.akVersion !== held.akVersion) return undefined;
    return signingKeyFormat(fromText(state.accountKey.signPublicKey)) ?? undefined;
}

async function keepOnDevice(
    userId: string,
    held: HeldKey,
    state: KeyState | null
): Promise<void> {
    await deviceLock.createDeviceLock(
        deviceStore(),
        userId,
        held.accountKey,
        held.akVersion,
        publishedFormat(state, held) ?? held.published
    );
    for (const listener of keptListeners) listener(userId);
}

const keptListeners = new Set<(userId: string) => void>();

/**
 * Told whenever an account key is kept on this browser - a sign-in, a QR
 * hand-over, a recovery code, a first key - so an open chat takes it at once
 * instead of at its next look (BUG-0259). Answers the unsubscribe.
 */
export function onAccountKeyKept(listener: (userId: string) => void): () => void {
    keptListeners.add(listener);
    return () => void keptListeners.delete(listener);
}

/**
 * Where a rotation keeps the next generation on this browser until the server
 * has committed it (`key-rotation-client.ts`): a device lock of its own, under
 * its own name, so the current generation's lock is never overwritten by a key
 * the account does not use yet. Deleted with every other lock at sign-out.
 */
export const nextGenerationSlot = (userId: string) => `${userId}/next`;

/**
 * The next generation this browser kept for a rotation, promoted to its
 * device lock once the account publishes it: how a rotation interrupted after
 * its commit finishes, on whichever call reaches the key first.
 */
export async function promoteNextGeneration(state: KeyState): Promise<HeldKey | null> {
    return promoteSlot(state, nextGenerationSlot(state.userId));
}

/**
 * Where the account's first key waits on this browser while its publish is in
 * flight (`createFirstKey`): a sign-in redirects without waiting for it, so the
 * page that made the key can be gone before the server's answer arrives
 * (BUG-0141). Promoted to the device lock by whichever call next finds the
 * account's published key to be this one.
 */
export const firstKeySlot = (userId: string) => `${userId}/first`;

/**
 * Where the key a password sign-in released waits on this browser until it is
 * checked against the account's published key and kept as the device lock
 * (BUG-0257). Written the moment the sign-in is answered, before anything else
 * goes over the network, so a page that moves on - the phone app's whole page
 * load after a sign-in always does - cannot take the key with it: the next
 * call that reaches for the key on the next page promotes it. It is the same
 * shape and protection as the device lock itself (a fresh non-extractable key
 * in IndexedDB); the password's own lock key is never stored.
 */
export const releasedKeySlot = (userId: string) => `${userId}/password`;

/**
 * Keep the account key a password sign-in just released, under
 * `releasedKeySlot`, before the page can move on. Opened here from the
 * envelope with this login's lock key, which stays in memory; nothing goes over
 * the network. Never throws.
 */
export async function keepReleasedKey(
    userId: string,
    lockKey: CryptoKey,
    lock: ReleasedLock
): Promise<boolean> {
    let accountKey: Uint8Array | null = null;
    try {
        const envelope = fromText(lock.envelope);
        if (envelope.length !== LOCK_ENVELOPE_BYTES) return false;
        accountKey = await (
            await openPasswordLock()
        ).openWithPassword(envelope, lockKey, userId, lock.akVersion);
        await deviceLock.createDeviceLock(
            deviceStore(),
            releasedKeySlot(userId),
            accountKey,
            lock.akVersion
        );
        return true;
    } catch {
        return false;
    } finally {
        accountKey?.fill(0);
    }
}

/**
 * A key kept under `slot`, moved to the device lock once it is the account's
 * published key. `dropStale` forgets a kept key that is not, for a slot whose
 * key can never become the published one later.
 */
async function promoteSlot(
    state: KeyState,
    slot: string,
    dropStale = false
): Promise<HeldKey | null> {
    const store = deviceStore();
    const next = await deviceLock.openDeviceLock(store, slot).catch(() => null);
    if (!next) return null;
    if (!(await isPublished(state, next))) {
        next.accountKey.fill(0);
        if (dropStale) await deviceLock.forgetDeviceLock(store, slot).catch(() => undefined);
        return null;
    }
    await keepOnDevice(state.userId, next, state);
    await deviceLock.forgetDeviceLock(store, slot).catch(() => undefined);
    return next;
}

/**
 * A key opened with the personal recovery code (recovery-kit-client.ts): kept on this device
 * only when it is the key the account published and logged, exactly the check
 * the QR hand-over makes. The caller zeroes `accountKey`.
 */
export async function adoptRecoveredKey(
    userId: string,
    accountKey: Uint8Array,
    akVersion: number
): Promise<boolean> {
    const keys = await account.accountPublicKeys(accountKey);
    if (!(await publishedKeyVerifier().verify(userId, akVersion, keys))) return false;
    await keepOnDevice(userId, { accountKey, akVersion }, await keyState());
    return true;
}

/** This browser's copy, only when it is still the account's published key. */
async function fromDevice(state: KeyState): Promise<HeldKey | null> {
    try {
        const held = await deviceLock.openDeviceLock(deviceStore(), state.userId);
        if (held && (await isPublished(state, held))) {
            // Noted while it is current: after a rotation elsewhere the server's word on it is not taken.
            const format = publishedFormat(state, held);
            if (format && format !== held.published)
                await deviceStore()
                    .note?.(state.userId, held.akVersion, format)
                    .catch(() => undefined);
            return held;
        }
        held?.accountKey.fill(0);
        // A rotation from this browser that committed before it could swap its lock.
        if (held && state.accountKey && state.accountKey.akVersion > held.akVersion) {
            const next = await promoteNextGeneration(state);
            if (next) return next;
        }
        // A first key whose publish outlived the page that made it (BUG-0141).
        if (!held && state.accountKey?.akVersion === FIRST_VERSION) {
            const first = await promoteSlot(state, firstKeySlot(state.userId));
            if (first) return first;
        }
        // A password sign-in whose page moved on before the key was kept (BUG-0257).
        return await promoteSlot(state, releasedKeySlot(state.userId), true);
    } catch {
        return null;
    }
}

/** This browser's copy of the published key, for the rotation. The caller zeroes it. */
export async function publishedDeviceKey(state: KeyState): Promise<HeldKey | null> {
    return fromDevice(state);
}

/**
 * A first key for an account that has none. Two sign-ins racing both get here;
 * the server keeps exactly one key per account, and the one whose publish was
 * refused discards its key without sealing a single lock under it.
 */
async function createFirstKey(userId: string): Promise<HeldKey | null> {
    const accountKey = account.generateAccountKey();
    const keys = await account.accountPublicKeys(accountKey);
    // Kept on this browser before the server hears of it: a publish that lands
    // after its page closed must not leave the account a key nobody holds (BUG-0141).
    const store = deviceStore();
    const slot = firstKeySlot(userId);
    await deviceLock.createDeviceLock(store, slot, accountKey, FIRST_VERSION);
    const created = await post<{ created: boolean }>({
        op: "create-account-key",
        akVersion: FIRST_VERSION,
        signPublicKey: toText(keys.signPublicKey),
        hpkePublicKey: toText(keys.hpkePublicKey)
    });
    if (created.data?.created === true) return { accountKey, akVersion: FIRST_VERSION };
    accountKey.fill(0);
    // Refused because another sign-in published first: this key is never the account's.
    // Any other failure leaves it, in case the publish went through after all.
    if (created.status === 409)
        await deviceLock.forgetDeviceLock(store, slot).catch(() => undefined);
    return null;
}

/** The key this browser can reach without a new lock: its device copy, or a
 *  brand-new one when the account has none at all. */
async function reachableKey(state: KeyState): Promise<HeldKey | null> {
    if (!state.accountKey) {
        const created = await createFirstKey(state.userId);
        if (created) {
            // Published by `createFirstKey` as every first key is: Ed25519.
            await keepOnDevice(state.userId, { ...created, published: "ed25519" }, state);
            await deviceLock
                .forgetDeviceLock(deviceStore(), firstKeySlot(state.userId))
                .catch(() => undefined);
        }
        return created;
    }
    return fromDevice(state);
}

/**
 * After a passkey sign-in that returned PRF output: open `AK` from this
 * passkey's lock, or seal that lock when it does not exist yet (creating `AK`
 * first when the account has none). A passkey without PRF never gets here.
 */
export async function settleAfterPasskey(
    credentialId: string,
    prfOutput: Uint8Array
): Promise<boolean> {
    let held: HeldKey | null = null;
    try {
        const state = await keyState();
        if (!state) return false;
        const lock = state.accountKey?.passkeyLocks.find(
            (entry) =>
                entry.lockId === credentialId && entry.akVersion === state.accountKey?.akVersion
        );
        if (lock) {
            const envelope = fromText(lock.envelope);
            if (envelope.length !== LOCK_ENVELOPE_BYTES) return false;
            const accountKey = await passkeyLock.openWithPasskey(
                envelope,
                prfOutput,
                state.userId,
                credentialId,
                lock.akVersion
            );
            held = { accountKey, akVersion: lock.akVersion };
            if (!(await isPublished(state, held))) return false;
            await keepOnDevice(state.userId, held, state);
            return true;
        }
        held = await reachableKey(state);
        if (!held) return false;
        const envelope = await passkeyLock.sealWithPasskey(
            held.accountKey,
            prfOutput,
            state.userId,
            credentialId,
            held.akVersion
        );
        const stored = await post<{ stored: boolean }>({
            op: "put-passkey-lock",
            lockId: credentialId,
            akVersion: held.akVersion,
            envelope: toText(envelope)
        });
        return stored.data?.stored === true;
    } catch {
        return false;
    } finally {
        held?.accountKey.fill(0);
        prfOutput.fill(0);
    }
}

interface ReleasedLock {
    readonly akVersion: number;
    readonly envelope: string;
}

/**
 * After a password sign-in that ended in a full session, on the page still
 * holding the password: open `AK` from the released password envelope, or -
 * when there is none, or it no longer opens because the password was reset -
 * take the key this browser can reach (creating the account's first one when
 * it has none) and seal a password lock for it through the OPAQUE unlock, the
 * only path that may write that envelope.
 */
export async function settleAfterPassword(
    password: string,
    released: { lockKey: CryptoKey; userId: string; lock: ReleasedLock | null } | null
): Promise<boolean> {
    let held: HeldKey | null = null;
    try {
        const state = await keyState();
        if (!state || !state.adopted) return false;
        if (released && released.userId === state.userId && released.lock) {
            const opened = await openReleased(state, released.lockKey, released.lock);
            if (opened) {
                held = opened;
                await keepOnDevice(state.userId, opened, state);
                // Kept: the copy the sign-in put aside for a page that moved on is not needed.
                await deviceLock
                    .forgetDeviceLock(deviceStore(), releasedKeySlot(state.userId))
                    .catch(() => undefined);
                return true;
            }
        }
        // No envelope came with this sign-in (an adoption, or a sign-in that
        // owed a second factor first): ask for it through a fresh OPAQUE
        // unlock, the only read that releases it, before deciding to seal.
        if (!released?.lock && state.accountKey?.hasPasswordLock) {
            const opened = await openWithUnlock(password, state);
            if (opened) {
                held = opened;
                await keepOnDevice(state.userId, opened, state);
                return true;
            }
        }
        held = await reachableKey(state);
        if (!held) return false;
        return await sealPasswordLock(password, held);
    } catch {
        return false;
    } finally {
        held?.accountKey.fill(0);
    }
}

/** The password envelope through an OPAQUE unlock that writes nothing. */
async function openWithUnlock(password: string, state: KeyState): Promise<HeldKey | null> {
    const login = await passwordWorker.startPasswordLogin(password);
    const step = await post<{
        loginId: string;
        loginResponse: string;
        userId: string;
        ksfVersion?: passwordLock.PasswordKsfVersion;
    }>({
        op: "unlock-start",
        startLoginRequest: login.startLoginRequest
    });
    if (!step.data || step.data.userId !== state.userId) return null;
    const finished = await passwordWorker.finishPasswordLogin({
        state: login.state,
        loginResponse: step.data.loginResponse,
        password,
        userId: step.data.userId,
        ksfVersion: step.data.ksfVersion
    });
    const done = await post<{ passwordLock: ReleasedLock | null }>({
        op: "unlock-finish",
        loginId: step.data.loginId,
        finishLoginRequest: finished.finishLoginRequest
    });
    if (!done.data?.passwordLock) return null;
    return openReleased(state, finished.lockKey, done.data.passwordLock);
}

async function openReleased(
    state: KeyState,
    lockKey: CryptoKey,
    lock: ReleasedLock
): Promise<HeldKey | null> {
    try {
        const envelope = fromText(lock.envelope);
        if (envelope.length !== LOCK_ENVELOPE_BYTES) return null;
        const accountKey = await (
            await openPasswordLock()
        ).openWithPassword(envelope, lockKey, state.userId, lock.akVersion);
        const held = { accountKey, akVersion: lock.akVersion };
        if (await isPublished(state, held)) return held;
        accountKey.fill(0);
        return null;
    } catch {
        return null;
    }
}

/**
 * Seal a password lock for `held` through the OPAQUE unlock, the only path that
 * may write one. For a rotation (`key-rotation-client.ts`) `held` is the next
 * generation, which the server keeps beside the rotation until its commit.
 */
export async function sealPasswordLock(password: string, held: HeldKey): Promise<boolean> {
    const login = await passwordWorker.startPasswordLogin(password);
    const step = await post<{
        loginId: string;
        loginResponse: string;
        userId: string;
        ksfVersion?: passwordLock.PasswordKsfVersion;
    }>({
        op: "unlock-start",
        startLoginRequest: login.startLoginRequest
    });
    if (!step.data) return false;
    const finished = await passwordWorker.finishPasswordLogin({
        state: login.state,
        loginResponse: step.data.loginResponse,
        password,
        userId: step.data.userId,
        ksfVersion: step.data.ksfVersion
    });
    const envelope = await (
        await openPasswordLock()
    ).sealWithPassword(held.accountKey, finished.lockKey, step.data.userId, held.akVersion);
    const done = await post<{ passwordLock: ReleasedLock | null }>({
        op: "unlock-finish",
        loginId: step.data.loginId,
        finishLoginRequest: finished.finishLoginRequest,
        passwordLock: { akVersion: held.akVersion, envelope: toText(envelope) }
    });
    return done.data?.passwordLock?.envelope === toText(envelope);
}

/** How an unlock asked for on a chat screen ended. */
export type UnlockResult = "unlocked" | "wrong" | "cancelled" | "unavailable" | "failed";

const passwordRejected = (caught: unknown): boolean =>
    caught instanceof Error && caught.name === "PasswordRejectedError";

/**
 * Open the account key on this signed-in browser with the account's password,
 * right where it is missing (BUG-0295). A key reached a device only at sign-in
 * before, so a phone that stayed signed in - or signed in by a link, a code or
 * a connection - never asked for it again. The same OPAQUE unlock a sign-in
 * runs: the password never leaves the tab, and the server throttles it per
 * account. Never throws.
 */
export async function unlockWithPassword(password: string): Promise<UnlockResult> {
    let held: HeldKey | null = null;
    try {
        const state = await keyState();
        if (!state?.accountKey) return "failed";
        if (!state.accountKey.hasPasswordLock) return "unavailable";
        held = await openWithUnlock(password, state);
        if (!held) return "failed";
        await keepOnDevice(state.userId, held, state);
        return "unlocked";
    } catch (caught) {
        return passwordRejected(caught) ? "wrong" : "failed";
    } finally {
        held?.accountKey.fill(0);
    }
}

/**
 * Open the account key on this signed-in browser with a passkey that holds a
 * lock for it (BUG-0295). The PRF output is the proof - only the authenticator
 * holding the credential produces the bytes that open the lock - so the
 * assertion is not sent anywhere, as with the vault's passkey unlock. Never throws.
 */
export async function unlockWithPasskey(): Promise<UnlockResult> {
    try {
        const state = await keyState();
        const version = state?.accountKey?.akVersion;
        const ids = (state?.accountKey?.passkeyLocks ?? [])
            .filter((lock) => lock.akVersion === version)
            .map((lock) => lock.lockId);
        if (!state || !ids.length) return "unavailable";
        if (typeof navigator === "undefined" || typeof navigator.credentials?.get !== "function")
            return "unavailable";
        let assertion: Credential | null;
        try {
            assertion = await navigator.credentials.get({
                publicKey: {
                    challenge: globalThis.crypto.getRandomValues(new Uint8Array(32)),
                    rpId: window.location.hostname,
                    allowCredentials: ids.map((id) => ({
                        type: "public-key" as const,
                        id: new Uint8Array(fromText(id))
                    })),
                    userVerification: "required",
                    timeout: 120_000,
                    extensions:
                        (await passkeyLock.prfExtension()) as AuthenticationExtensionsClientInputs
                }
            });
        } catch (caught) {
            const name = caught instanceof DOMException ? caught.name : "";
            return name === "NotAllowedError" || name === "AbortError" ? "cancelled" : "failed";
        }
        if (!assertion || !("getClientExtensionResults" in assertion)) return "failed";
        const key = assertion as PublicKeyCredential;
        const output = passkeyLock.prfOutputOf(key.getClientExtensionResults());
        if (!output) return "unavailable";
        return (await settleAfterPasskey(toText(new Uint8Array(key.rawId)), output))
            ? "unlocked"
            : "failed";
    } catch {
        return "failed";
    }
}

/**
 * Seal a password lock for the key this browser holds, so the account's other
 * signed-in devices can open it with the password where they are (BUG-0295).
 * A key made by opening chat (`setUpAccountKey`) had no lock until the next
 * password sign-in on this browser, which a browser that stays signed in never
 * reaches - leaving the key on this one device only. Never throws.
 */
export async function lockWithPassword(password: string): Promise<UnlockResult> {
    let held: HeldKey | null = null;
    try {
        const state = await keyState();
        if (!state?.accountKey) return "failed";
        if (!state.adopted) return "unavailable";
        if (state.accountKey.hasPasswordLock) return "unlocked";
        held = await fromDevice(state);
        if (!held) return "failed";
        return (await sealPasswordLock(password, held)) ? "unlocked" : "failed";
    } catch (caught) {
        return passwordRejected(caught) ? "wrong" : "failed";
    } finally {
        held?.accountKey.fill(0);
    }
}

/** The new browser's side of a QR sign-in: an offer for one flow. */
export async function createKeyOffer(): Promise<{ offer: qr.QrOffer; text: string }> {
    const offer = await qr.createQrOffer();
    return { offer, text: toText(offer.publicKey) };
}

/** The QR's link for a flow: the code's address plus the offer's fragment. */
export async function offerLink(url: string, flowId: string, offer: qr.QrOffer): Promise<string> {
    return `${url}${await qr.offerFragment(flowId, offer)}`;
}

/** The new browser, once approved: open, verify and keep what was sealed for it. */
export async function acceptKeyDelivery(
    offer: qr.QrOffer,
    delivery: {
        userId: string;
        flowId: string;
        transfer: Parameters<typeof qr.decodeQrApproval>[0];
    }
): Promise<boolean> {
    let held: HeldKey | null = null;
    try {
        held = await qr.openQrApproval({
            offer,
            flowId: delivery.flowId,
            userId: delivery.userId,
            approval: qr.decodeQrApproval(delivery.transfer),
            verifier: publishedKeyVerifier()
        });
        await keepOnDevice(delivery.userId, held, await keyState());
        return true;
    } catch {
        return false;
    } finally {
        held?.accountKey.fill(0);
    }
}

/**
 * The approving device: seal this browser's `AK` for the device that showed
 * the QR. Null - and the approval goes ahead without it - when this browser
 * holds no key, the key is not the published one, or the server's copy of the
 * offer does not match what the QR committed to.
 */
export async function sealForScannedCode(input: {
    approverDeviceId: string;
    flowId: string;
    keyOffer: string;
    fragment: string;
}): Promise<ReturnType<typeof qr.encodeQrApproval> | null> {
    let held: HeldKey | null = null;
    try {
        const scanned = qr.readOfferFragment(input.fragment);
        if (!scanned) return null;
        const state = await keyState();
        if (!state) return null;
        held = await fromDevice(state);
        if (!held) return null;
        const approval = await qr.sealQrApproval({
            accountKey: held.accountKey,
            akVersion: held.akVersion,
            userId: state.userId,
            flowId: input.flowId,
            approverDeviceId: input.approverDeviceId,
            offerPublicKey: fromText(input.keyOffer),
            scanned
        });
        return qr.encodeQrApproval(approval);
    } catch {
        return null;
    } finally {
        held?.accountKey.fill(0);
    }
}
