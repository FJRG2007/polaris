/**
 * New devices of an account reaching its end-to-end keys from its other
 * devices (docs/chat-e2ee-mls.md, "New devices of an account"): the browser
 * half of `device-handover.ts`.
 *
 * - A signed-in browser without the account key asks for it (`requestKey`)
 *   and collects the answer (`collectKey`). The offer is derived from a seed
 *   kept in a device lock slot of its own, so a reload, or an answer that
 *   arrives while the page was closed, still opens.
 * - A browser holding the key reads the account's waiting requests
 *   (`pendingRequests`) and answers them (`approve`): on its own in
 *   convenient mode, after a person compared the code in strict mode.
 * - The account's mode is a statement signed with the account key
 *   (`setTrustMode`); what a browser acts on is `effectiveTrust` of what the
 *   server served and the strictest revision this browser has believed.
 *
 * The server relays bytes it cannot open either way: an X-Wing public key one
 * way, the account key sealed to it the other.
 */

import * as qr from "@polaris/chat-crypto/qr-approval";
import type { KeysBody } from "@/lib/chat/e2ee/schemas";
import * as keys from "@/lib/chat/e2ee/account-key-client";
import { fromText, toText } from "@/lib/chat/e2ee/base64url";
import * as deviceLock from "@polaris/chat-crypto/device-lock";
import * as handover from "@polaris/chat-crypto/device-handover";

const ROUTE = "/api/e2ee/keys";
/** Where this browser keeps the seed of its open request, beside its other device locks (wiped at sign-out). */
export const handoverSlot = (userId: string) => `${userId}/handover`;
const REMEMBERED = "polaris:e2ee-device-trust:";

export type DeviceTrustMode = handover.DeviceTrustMode;

/** The account's mode as the server serves it, before this browser checks it. */
interface ServedTrust {
    readonly mode: string;
    readonly revision: number;
    readonly akVersion: number;
    readonly signature: string;
}

/** The answer to one op: `data` only on success, `error` the reason of a refusal (409). */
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
        const parsed = (await response.json().catch(() => null)) as unknown;
        if (response.ok) return { status: response.status, data: parsed as T, error: null };
        const reason = (parsed as { error?: unknown } | null)?.error;
        return {
            status: response.status,
            data: null,
            error: typeof reason === "string" ? reason : null
        };
    } catch {
        return { status: 0, data: null, error: null };
    }
}

function remembered(userId: string): handover.RememberedTrust | null {
    try {
        const value = JSON.parse(
            localStorage.getItem(REMEMBERED + userId) ?? "null"
        ) as handover.RememberedTrust | null;
        if (
            value &&
            handover.DEVICE_TRUST_MODES.includes(value.mode) &&
            Number.isInteger(value.revision)
        )
            return value;
    } catch {
        // Unreadable is the same as never seen.
    }
    return null;
}

function remember(userId: string, trust: handover.RememberedTrust): void {
    try {
        localStorage.setItem(REMEMBERED + userId, JSON.stringify(trust));
    } catch {
        // Storage refused: the next read works from the server alone, strict still believed at once.
    }
}

/**
 * The mode this browser acts on. A served convenient statement counts only
 * when the account's published signing key signed it; strict is believed from
 * anywhere, and the strictest newer revision this browser saw is kept.
 */
export async function trustOf(
    userId: string,
    signPublicKey: string | null,
    served: ServedTrust | null
): Promise<handover.RememberedTrust> {
    let checked: { mode: DeviceTrustMode; revision: number; verified: boolean } | null = null;
    if (served && handover.DEVICE_TRUST_MODES.includes(served.mode as DeviceTrustMode)) {
        const mode = served.mode as DeviceTrustMode;
        const verified =
            signPublicKey !== null &&
            (await handover.verifyTrustStatement(
                fromText(signPublicKey),
                { userId, mode, revision: served.revision, akVersion: served.akVersion },
                fromText(served.signature)
            ));
        checked = { mode, revision: served.revision, verified };
    }
    const effective = handover.effectiveTrust(checked, remembered(userId));
    if (effective.revision > 0) remember(userId, effective);
    return effective;
}

/** The device id a seed names: derived, so nothing but the sealed seed is kept. */
async function deviceIdOf(seed: Uint8Array): Promise<string> {
    const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", seed.slice()));
    return toText(digest.subarray(0, 16));
}

async function offerOf(userId: string): Promise<qr.QrOffer> {
    const store = keys.deviceStore();
    const slot = handoverSlot(userId);
    // A store that did not answer throws here, and nothing is asked: a fresh seed over one that
    // is still there would be a new device id, announced as a new device (BUG-0313).
    const record = await store.read(slot);
    const kept = record ? await deviceLock.openDeviceLock(store, slot).catch(() => null) : null;
    let seed = kept?.accountKey ?? null;
    if (!seed || seed.length !== handover.OFFER_SEED_BYTES) {
        seed = handover.newOfferSeed().seed;
        await deviceLock.createDeviceLock(store, slot, seed, 0);
    }
    try {
        return await handover.offerFromSeed(seed, await deviceIdOf(seed));
    } finally {
        seed.fill(0);
    }
}

/** A request this browser has open: what it collects the answer with, and the code a strict approval compares. */
export interface OpenRequest {
    readonly userId: string;
    readonly requestId: string;
    readonly offer: qr.QrOffer;
    readonly code: string;
    readonly mode: DeviceTrustMode;
    /** How many other sessions of the account are signed in: none means nobody can answer. */
    readonly otherSessions: number;
}

/**
 * Whether this browser's device lock store answered at all. Safari on iOS can
 * lose its IndexedDB connection after the page went to the background ("Connection
 * to Indexed Database server lost", WebKit bugs 197050 and 273827), and every
 * read then fails until a reload; that is not "no key here" (BUG-0313).
 */
async function lockStoreAnswers(userId: string): Promise<boolean> {
    try {
        await keys.deviceStore().read(userId);
        return true;
    } catch {
        return false;
    }
}

/**
 * Ask the account's other devices for its key; null when this browser holds
 * it, when its own key store did not answer (asked again on the next look), or
 * when sealed chat is not served.
 */
export async function requestKey(): Promise<OpenRequest | null> {
    const state = await keys.keyState();
    if (!state?.accountKey) return null;
    const held = await keys.publishedDeviceKey(state);
    if (held) {
        held.accountKey.fill(0);
        return null;
    }
    if (!(await lockStoreAnswers(state.userId))) return null;
    const offer = await offerOf(state.userId);
    const answer = await post<{
        requestId: string;
        otherSessions: number;
        trust: ServedTrust | null;
    }>({
        op: "handover-request",
        newDeviceId: offer.newDeviceId,
        publicKey: toText(offer.publicKey)
    });
    if (!answer.data) return null;
    const { requestId } = answer.data;
    const trust = await trustOf(state.userId, state.accountKey.signPublicKey, answer.data.trust);
    const code = await handover.handoverCode(
        await qr.offerCommitment(requestId, offer.newDeviceId, offer.publicKey)
    );
    return {
        userId: state.userId,
        requestId,
        offer,
        code,
        mode: trust.mode,
        otherSessions: answer.data.otherSessions
    };
}

export type CollectResult = "kept" | "waiting" | "denied" | "gone" | "failed";

/** Read the answer to `request` and keep the key it carries once it checks out. */
export async function collectKey(request: OpenRequest): Promise<CollectResult> {
    const answer = await post<{
        state: "answered" | "waiting" | "denied" | "unknown";
        transfer?: Parameters<typeof qr.decodeQrApproval>[0];
    }>({
        op: "handover-delivery",
        requestId: request.requestId
    });
    if (!answer.data) return "failed";
    if (answer.data.state === "waiting") return "waiting";
    if (answer.data.state === "denied") return "denied";
    if (answer.data.state === "unknown" || !answer.data.transfer) return "gone";
    const kept = await keys.acceptKeyDelivery(request.offer, {
        userId: request.userId,
        flowId: request.requestId,
        transfer: answer.data.transfer
    });
    if (!kept) return "failed";
    await deviceLock
        .forgetDeviceLock(keys.deviceStore(), handoverSlot(request.userId))
        .catch(() => undefined);
    return "kept";
}

/** A request of another device of this account, as a browser holding the key sees it. */
export interface PendingRequest {
    readonly requestId: string;
    readonly newDeviceId: string;
    readonly publicKey: Uint8Array;
    readonly origin: string;
    readonly createdAt: string;
    /** The code the new device shows, computed from the key the server relayed. */
    readonly code: string;
}

/** A device handed the key lately, which every other device of the account announces with Remove. */
export interface AddedDevice {
    readonly requestId: string;
    readonly origin: string;
    readonly answeredAt: string;
}

/** The waiting requests, the devices added lately and the mode, on a browser that holds the account key; null anywhere else. */
export async function pendingRequests(): Promise<{
    mode: DeviceTrustMode;
    requests: PendingRequest[];
    added: AddedDevice[];
} | null> {
    const state = await keys.keyState();
    if (!state?.accountKey) return null;
    const held = await keys.publishedDeviceKey(state);
    if (!held) return null;
    held.accountKey.fill(0);
    const answer = await post<{
        trust: ServedTrust | null;
        requests: {
            requestId: string;
            newDeviceId: string;
            publicKey: string;
            origin: string;
            createdAt: string;
        }[];
        added?: AddedDevice[];
    }>({ op: "handover-pending" });
    if (!answer.data) return null;
    const trust = await trustOf(state.userId, state.accountKey.signPublicKey, answer.data.trust);
    const requests: PendingRequest[] = [];
    for (const entry of answer.data.requests) {
        try {
            const publicKey = fromText(entry.publicKey);
            const code = await handover.handoverCode(
                await qr.offerCommitment(entry.requestId, entry.newDeviceId, publicKey)
            );
            requests.push({ ...entry, publicKey, code });
        } catch {
            // A malformed key cannot be sealed to: left for the person to deny.
        }
    }
    return { mode: trust.mode, requests, added: answer.data.added ?? [] };
}

export type ApproveResult = "approved" | "answered" | "code" | "no-key" | "failed";

/**
 * Seal this browser's account key to `request`. In strict mode the code the
 * person compared goes with it, and the server checks it against the key it
 * relayed.
 */
export async function approve(
    request: PendingRequest,
    approverDeviceId: string,
    confirmedCode?: string
): Promise<ApproveResult> {
    const state = await keys.keyState();
    if (!state?.accountKey) return "no-key";
    const held = await keys.publishedDeviceKey(state);
    if (!held) return "no-key";
    try {
        const approval = await qr.sealQrApproval({
            accountKey: held.accountKey,
            akVersion: held.akVersion,
            userId: state.userId,
            flowId: request.requestId,
            approverDeviceId,
            offerPublicKey: request.publicKey,
            scanned: {
                commitment: await qr.offerCommitment(
                    request.requestId,
                    request.newDeviceId,
                    request.publicKey
                ),
                newDeviceId: request.newDeviceId
            }
        });
        const answer = await post<{ ok: true } | { error: string }>({
            op: "handover-answer",
            requestId: request.requestId,
            transfer: qr.encodeQrApproval(approval),
            ...(confirmedCode ? { confirmedCode } : {})
        });
        if (answer.status === 409) return answer.error === "code" ? "code" : "answered";
        return answer.data ? "approved" : "failed";
    } catch {
        return "failed";
    } finally {
        held.accountKey.fill(0);
    }
}

/** "Not mine": the request closes with no key. */
export async function deny(requestId: string): Promise<boolean> {
    return (await post<{ ok: true }>({ op: "handover-deny", requestId })).data !== null;
}

/** "It's mine": no browser of the account shows that device's notice again, nor a later request of it. */
export async function keep(requestId: string): Promise<boolean> {
    return (await post<{ ok: true }>({ op: "handover-keep", requestId })).data !== null;
}

/** "Remove": the request's session ends, its device leaves every group, and a key it was handed asks for a rotation. */
export async function remove(requestId: string): Promise<boolean> {
    return (await post<{ ok: true }>({ op: "handover-remove", requestId })).data !== null;
}

/** The account's mode as this browser acts on it; null when sealed chat is not served or the account has no key. */
export async function currentTrust(): Promise<{
    mode: DeviceTrustMode;
    revision: number;
    held: boolean;
} | null> {
    const state = await keys.keyState();
    if (!state?.accountKey) return null;
    const answer = await post<{ trust: ServedTrust | null }>({ op: "device-trust" });
    if (!answer.data) return null;
    const trust = await trustOf(state.userId, state.accountKey.signPublicKey, answer.data.trust);
    const held = await keys.publishedDeviceKey(state);
    held?.accountKey.fill(0);
    return { ...trust, held: held !== null };
}

export type SetTrustResult = "saved" | "no-key" | "failed";

/** Sign and store a new revision of the account's mode, from a browser that holds the key. */
export async function setTrustMode(mode: DeviceTrustMode): Promise<SetTrustResult> {
    const state = await keys.keyState();
    if (!state?.accountKey) return "no-key";
    const current = await post<{ trust: ServedTrust | null }>({ op: "device-trust" });
    if (!current.data) return "failed";
    const known = await trustOf(state.userId, state.accountKey.signPublicKey, current.data.trust);
    const revision = Math.max(known.revision, current.data.trust?.revision ?? 0) + 1;
    const held = await keys.publishedDeviceKey(state);
    if (!held) return "no-key";
    try {
        const statement = { userId: state.userId, mode, revision, akVersion: held.akVersion };
        const signature = await handover.signTrustStatement(
            held.accountKey,
            statement,
            fromText(state.accountKey.signPublicKey)
        );
        const answer = await post<{ ok: true }>({
            op: "set-device-trust",
            mode,
            revision,
            akVersion: held.akVersion,
            signature: toText(signature)
        });
        if (!answer.data) return "failed";
        remember(state.userId, { mode, revision });
        return "saved";
    } catch {
        return "failed";
    } finally {
        held.accountKey.fill(0);
    }
}
