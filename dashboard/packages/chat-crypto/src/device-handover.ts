/**
 * A signed-in device of an account receiving the account key from another of
 * its devices, with nobody scanning anything (docs/chat-e2ee-mls.md, "New
 * devices of an account").
 *
 * The transport is the QR hand-over's (`qr-approval.ts`): the new device makes
 * an ephemeral X-Wing pair, the approving device seals `AK` to it and signs the
 * transcript with the account's signing key, and the new device keeps the key
 * only once it is the account's published and logged key. What changes is
 * where the commitment comes from. The QR carried it past the server; here the
 * approving device computes it from what the server relays, so the account's
 * device-trust mode decides whether that is enough:
 *
 * - **convenient**: it is. Any device signed in to the account gets the key,
 *   like a new Discord or Matrix device of the same account. A server that
 *   registers a device of its own gets it too; every other device of the
 *   account is told at once and can remove it.
 * - **strict**: a person approves on a device that already holds the key,
 *   after comparing `handoverCode` on both screens. A key the server swapped
 *   in gives a different code, as in Matrix's SAS and Bluetooth's numeric
 *   comparison.
 *
 * The mode itself is a statement signed with the account key, so a server
 * cannot turn strict back into convenient: it can only withhold the newest
 * statement, which each device answers by remembering the strictest revision it
 * has seen (`effectiveTrust`).
 */

import { XWing } from "@hpke/hybridkem-x-wing";
import type { QrOffer } from "./qr-approval";
import { signAsAccount, verifyAsAccount } from "./hybrid-signature";
import { canonical, owned, randomBytes, toBase64Url } from "./bytes";

export type DeviceTrustMode = "convenient" | "strict";
export const DEVICE_TRUST_MODES: readonly DeviceTrustMode[] = ["convenient", "strict"];

const CODE_LABEL = "polaris/e2ee/device-handover/v1/code";
const TRUST_LABEL = "polaris/e2ee/device-trust/v1";
/** Three groups of four digits: about 40 bits, Matrix's decimal SAS length. */
const CODE_GROUPS = 3;

/**
 * The code both screens show for one hand-over, from the offer's commitment
 * (`offerCommitment`): the new device from its own key, the approving device
 * from the key the server handed it. Equal codes mean the same key.
 */
export async function handoverCode(commitment: Uint8Array): Promise<string> {
    const digest = new Uint8Array(
        await crypto.subtle.digest("SHA-256", owned(canonical(CODE_LABEL, commitment)))
    );
    const view = new DataView(digest.buffer);
    const groups: string[] = [];
    for (let index = 0; index < CODE_GROUPS; index++)
        groups.push(String(view.getUint32(index * 4) % 10_000).padStart(4, "0"));
    return groups.join(" ");
}

/** The seed an offer is derived from: 32 bytes, kept in a device lock slot so a reload keeps the same request. */
export const OFFER_SEED_BYTES = 32;

/**
 * An offer derived from a seed (X-Wing's key derivation is deterministic), so
 * the new device can keep only the seed, sealed like the account key itself,
 * and still open an answer that arrives after the page was closed - the case
 * of no other device being online when it asked.
 */
export async function offerFromSeed(seed: Uint8Array, newDeviceId: string): Promise<QrOffer> {
    if (seed.length !== OFFER_SEED_BYTES || !newDeviceId)
        throw new RangeError("An offer seed is 32 bytes and names its device");
    const kem = new XWing();
    const pair = await kem.deriveKeyPair(owned(seed).buffer);
    const publicKey = new Uint8Array(await kem.serializePublicKey(pair.publicKey));
    return { privateKey: pair.privateKey, publicKey, newDeviceId };
}

/** A fresh seed and device id for a new offer. */
export function newOfferSeed(): { seed: Uint8Array; newDeviceId: string } {
    return { seed: randomBytes(OFFER_SEED_BYTES), newDeviceId: toBase64Url(randomBytes(16)) };
}

/** One revision of an account's device-trust mode. */
export interface TrustStatement {
    readonly userId: string;
    readonly mode: DeviceTrustMode;
    readonly revision: number;
    readonly akVersion: number;
}

/** The bytes a trust statement's signature covers. */
export function trustStatementBytes(statement: TrustStatement): Uint8Array {
    if (!DEVICE_TRUST_MODES.includes(statement.mode))
        throw new RangeError("Unknown device trust mode");
    return canonical(
        TRUST_LABEL,
        statement.userId,
        statement.mode,
        statement.revision,
        statement.akVersion
    );
}

/**
 * Sign a statement with the account key (on a device that holds it). `published`
 * is the signing key the account has published: a hybrid one gets a hybrid signature.
 */
export async function signTrustStatement(
    accountKey: Uint8Array,
    statement: TrustStatement,
    published?: Uint8Array
): Promise<Uint8Array> {
    return signAsAccount(accountKey, trustStatementBytes(statement), published);
}

/** Whether `signature` is the account signing key's over `statement`, Ed25519 or hybrid. Never throws. */
export async function verifyTrustStatement(
    signPublicKey: Uint8Array,
    statement: TrustStatement,
    signature: Uint8Array
): Promise<boolean> {
    try {
        return await verifyAsAccount(signPublicKey, trustStatementBytes(statement), signature);
    } catch {
        return false;
    }
}

/** What a device remembers of the account's mode: the newest revision it believed. */
export interface RememberedTrust {
    readonly mode: DeviceTrustMode;
    readonly revision: number;
}

/**
 * The mode a device acts on, from what the server served and what the device
 * remembers. Strict from anywhere is believed at once - it only ever withholds
 * a key. Convenient is believed only from a statement that verifies and is no
 * older than the strictest the device remembers, so a server can neither forge
 * a downgrade nor replay an old one. With nothing served and nothing
 * remembered, the account never chose: convenient.
 */
export function effectiveTrust(
    served: {
        readonly mode: DeviceTrustMode;
        readonly revision: number;
        readonly verified: boolean;
    } | null,
    remembered: RememberedTrust | null
): RememberedTrust {
    if (served?.mode === "strict") {
        if (remembered && remembered.revision > served.revision) return remembered;
        return { mode: "strict", revision: served.revision };
    }
    if (served && served.verified && (!remembered || served.revision >= remembered.revision))
        return { mode: "convenient", revision: served.revision };
    return remembered ?? { mode: "convenient", revision: 0 };
}
