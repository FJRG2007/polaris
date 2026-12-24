/**
 * The content layer over MLS (docs/chat-e2ee-proposal.md 4.2 items 3-4,
 * docs/chat-e2ee-mls.md): one ciphertext per message under a key derived from
 * the conversation's history key `HK(c, e)`, so a device that joins later can
 * read the past once it holds `HK` - which MLS alone cannot give it.
 *
 *     salt     = 16 fresh random bytes, one per seal
 *     K, nonce = HKDF-SHA256(HK, salt = salt,
 *                            info = canonical(LABEL, "message", conversation, epoch, messageId, sender[, revision]))
 *     sealed   = version(2) || salt || AES-256-GCM(K, nonce, plaintext, aad = version || salt || info)
 *
 * Key and nonce both come from the derivation (11.1 item 1: no bare random
 * nonce). The per-seal salt makes every seal derive its own key and nonce, so
 * sealing two different plaintexts under one binding - an edit sealed twice, a
 * send retried with other content under the same `clientKey` - never reuses a
 * key and nonce pair. Version 1 (no salt, an empty HKDF salt) is what was
 * written before; it still opens, and nothing writes it any more. Everything the
 * message is bound to - conversation, epoch, message, sender leaf - is in the
 * info and the AAD (11.1 item 2), so a ciphertext moved to another message,
 * conversation, epoch or sender does not open.
 *
 * `HK` travels to the group's devices as an MLS application message, and to
 * each member account (history for its next new device) and the dormant
 * members as a signed hybrid post-quantum envelope (`sealSignedHistoryKey`, 4.5).
 *
 * Each sealed message also carries its device's signature (proposal 4.2):
 * Ed25519 under the sending device's MLS signature key, made by the binding's
 * `signContent`, over
 *
 *     CONTENT_SIGNATURE_LABEL || canonical(LABEL, "signature", conversation, epoch, messageId, sender, [revision,] SHA-256(sealed))
 *
 * so a member holding `HK` - every member, and every device of every member
 * account later - still cannot write a message in another device's name.
 *
 * An edit is a new revision of the same message: revision 0 is the message as
 * sent, and each edit seals and signs the next one. A revision above 0 is in
 * both the info and the signed payload (after the sender, as the number
 * `revision`), so a version cannot be passed off as another revision of the
 * same message, and a reader that has seen revision n can refuse any version
 * below it - the server cannot hand back an earlier version as the latest.
 * Revision 0 derives and signs exactly as before revisions existed, so every
 * message already stored still opens.
 */

import { verifyEd25519 } from "./ed25519";
import { openHybrid, sealHybrid } from "./hybrid-envelope";
import { canonical, concat, owned, randomBytes } from "./bytes";

/** The format every seal writes: a per-seal random salt mixed into the derivation. */
export const MESSAGE_CONTENT_VERSION = 2;
/** The format written before the per-seal salt: still opened, never written. */
export const LEGACY_MESSAGE_CONTENT_VERSION = 1;
/** Random bytes each seal carries and mixes into its key and nonce derivation. */
export const SEAL_SALT_BYTES = 16;
const LABEL = "polaris/chat-e2ee/content/v1";
const HISTORY_KEY_PURPOSE = "history-key";
export const HISTORY_KEY_BYTES = 32;
const KEY_BYTES = 32;
const NONCE_BYTES = 12;
const TAG_BYTES = 16;
/** What the binding's `signContent` puts in front of the payload (polaris_core::mls::CONTENT_SIGNATURE_LABEL). */
const CONTENT_SIGNATURE_LABEL = new TextEncoder().encode(
    "polaris/chat-e2ee/content-signature/v1\u0000"
);
const SIGNATURE_BYTES = 64;
/** The highest revision a binding takes (what `canonical` binds as a number). */
export const MAX_REVISION = 0xffffffff;

/** What one message's ciphertext is bound to. */
export interface MessageBinding {
    /** The conversation (chat channel id). */
    readonly conversationId: string;
    /** The MLS epoch whose `HK` sealed it. */
    readonly epoch: bigint | number;
    /** The sending device's id for this message (the send's `clientKey`). */
    readonly messageId: string;
    /** The sender's MLS leaf index. */
    readonly senderLeaf: number;
    /** Which version of the message: 0 (or absent) as sent, then one more per edit. */
    readonly revision?: number;
}

export class MessageOpenError extends Error {
    constructor() {
        super("The message could not be opened");
        this.name = "MessageOpenError";
    }
}

/** A fresh history key for a new epoch, from the platform's CSPRNG only. */
export function newHistoryKey(): Uint8Array {
    return randomBytes(HISTORY_KEY_BYTES);
}

/** The binding's revision, checked: an unsigned 32-bit integer, 0 when absent. */
function revisionOf(binding: MessageBinding): number {
    const revision = binding.revision ?? 0;
    if (!Number.isInteger(revision) || revision < 0 || revision > MAX_REVISION)
        throw new RangeError("A revision is an unsigned 32-bit integer");
    return revision;
}

/** The revision as a bound field: none for revision 0, which binds as messages always did. */
const revisionField = (revision: number): number[] => (revision > 0 ? [revision] : []);

function infoOf(binding: MessageBinding): Uint8Array<ArrayBuffer> {
    const { conversationId, epoch, messageId, senderLeaf } = binding;
    if (!conversationId || !messageId)
        throw new RangeError("A message names its conversation and its id");
    if (!Number.isInteger(senderLeaf) || senderLeaf < 0)
        throw new RangeError("The sender leaf is a leaf index");
    if (BigInt(epoch) < 0n) throw new RangeError("The epoch is not negative");
    const revision = revisionField(revisionOf(binding));
    return owned(
        canonical(
            LABEL,
            "message",
            conversationId,
            BigInt(epoch).toString(),
            messageId,
            senderLeaf,
            ...revision
        )
    );
}

async function derivedBits(
    historyKey: Uint8Array,
    info: Uint8Array<ArrayBuffer>,
    salt: Uint8Array = new Uint8Array(0)
): Promise<Uint8Array> {
    if (historyKey.length !== HISTORY_KEY_BYTES) throw new RangeError("A history key is 32 bytes");
    const base = await crypto.subtle.importKey("raw", owned(historyKey), "HKDF", false, [
        "deriveBits"
    ]);
    return new Uint8Array(
        await crypto.subtle.deriveBits(
            { name: "HKDF", hash: "SHA-256", salt: owned(salt), info },
            base,
            (KEY_BYTES + NONCE_BYTES) * 8
        )
    );
}

async function splitBits(bits: Uint8Array): Promise<[CryptoKey, Uint8Array<ArrayBuffer>]> {
    const key = await crypto.subtle.importKey(
        "raw",
        owned(bits.subarray(0, KEY_BYTES)),
        "AES-GCM",
        false,
        ["encrypt", "decrypt"]
    );
    return [key, owned(bits.subarray(KEY_BYTES))];
}

/** A sealed value's header (the version byte, and the salt from version 2 on); null for one in no format this reads. */
function headerOf(sealed: Uint8Array): { header: Uint8Array; salt: Uint8Array } | null {
    if (sealed[0] === LEGACY_MESSAGE_CONTENT_VERSION && sealed.length >= 1 + TAG_BYTES)
        return { header: sealed.subarray(0, 1), salt: new Uint8Array(0) };
    if (sealed[0] === MESSAGE_CONTENT_VERSION && sealed.length >= 1 + SEAL_SALT_BYTES + TAG_BYTES)
        return {
            header: sealed.subarray(0, 1 + SEAL_SALT_BYTES),
            salt: sealed.subarray(1, 1 + SEAL_SALT_BYTES)
        };
    return null;
}

/** The size a sealed value adds to its plaintext, by its version byte; null for a version this does not read. */
function overheadOf(version: number | undefined): number | null {
    if (version === MESSAGE_CONTENT_VERSION) return 1 + SEAL_SALT_BYTES + TAG_BYTES;
    if (version === LEGACY_MESSAGE_CONTENT_VERSION) return 1 + TAG_BYTES;
    return null;
}

/** `plaintext` sealed under `HK` for `info`, with a fresh salt (the current format). */
async function sealUnder(
    historyKey: Uint8Array,
    info: Uint8Array<ArrayBuffer>,
    plaintext: Uint8Array
): Promise<Uint8Array> {
    const salt = randomBytes(SEAL_SALT_BYTES);
    const header = concat(Uint8Array.of(MESSAGE_CONTENT_VERSION), salt);
    const [key, iv] = await splitBits(await derivedBits(historyKey, info, salt));
    const sealed = await crypto.subtle.encrypt(
        { name: "AES-GCM", iv, additionalData: owned(concat(header, info)) },
        key,
        owned(plaintext)
    );
    return concat(header, new Uint8Array(sealed));
}

/** Open a value sealed by `sealUnder`, or in the format before it; one coarse error for every failure. */
async function openUnder(
    historyKey: Uint8Array,
    info: () => Uint8Array<ArrayBuffer>,
    sealed: Uint8Array
): Promise<Uint8Array> {
    const head = headerOf(sealed);
    if (!head) throw new MessageOpenError();
    try {
        const bound = info();
        const [key, iv] = await splitBits(await derivedBits(historyKey, bound, head.salt));
        const opened = await crypto.subtle.decrypt(
            { name: "AES-GCM", iv, additionalData: owned(concat(head.header, bound)) },
            key,
            owned(sealed.subarray(head.header.length))
        );
        return new Uint8Array(opened);
    } catch {
        throw new MessageOpenError();
    }
}

/** Seal one message's content (the serialized message payload) under `HK`. */
export async function sealMessage(
    historyKey: Uint8Array,
    binding: MessageBinding,
    plaintext: Uint8Array
): Promise<Uint8Array> {
    return sealUnder(historyKey, infoOf(binding), plaintext);
}

/** Open a message sealed by `sealMessage` (either format); one coarse error for every failure. */
export async function openMessage(
    historyKey: Uint8Array,
    binding: MessageBinding,
    sealed: Uint8Array
): Promise<Uint8Array> {
    return openUnder(historyKey, () => infoOf(binding), sealed);
}

/** The size of a message disclosure: its own key and nonce, nothing else. */
export const DISCLOSURE_BYTES = KEY_BYTES + NONCE_BYTES;

/**
 * One message's own key and nonce (the HKDF output for its binding and, from
 * version 2 on, the salt in `sealed`), for a reader who hands that message -
 * and only that message - to a moderator (docs/chat-e2ee-mls.md, "Sealed
 * reports"). It opens no other message, no other revision or seal of this one,
 * and says nothing about `HK`: HKDF is one-way and every seal derives from its
 * own info and salt. Without `sealed` it is the version 1 derivation.
 */
export async function messageDisclosure(
    historyKey: Uint8Array,
    binding: MessageBinding,
    sealed?: Uint8Array
): Promise<Uint8Array> {
    const salt = sealed ? headerOf(sealed)?.salt : undefined;
    if (sealed && !salt) throw new MessageOpenError();
    return derivedBits(historyKey, infoOf(binding), salt);
}

/**
 * Open a stored sealed message with a reader's disclosure of it. The stored
 * ciphertext is what the sender signed, so the caller checks that signature
 * (`verifyMessageSignature`) first: then what opens is what the sender sealed,
 * since finding a second key that passes GCM's tag over a fixed ciphertext and
 * AAD is a 2^-128 guess. One coarse error for every failure.
 */
export async function openDisclosed(
    disclosure: Uint8Array,
    binding: MessageBinding,
    sealed: Uint8Array
): Promise<Uint8Array> {
    const head = headerOf(sealed);
    if (disclosure.length !== DISCLOSURE_BYTES || !head) throw new MessageOpenError();
    try {
        const info = infoOf(binding);
        const [key, iv] = await splitBits(disclosure);
        const opened = await crypto.subtle.decrypt(
            { name: "AES-GCM", iv, additionalData: owned(concat(head.header, info)) },
            key,
            owned(sealed.subarray(head.header.length))
        );
        return new Uint8Array(opened);
    } catch {
        throw new MessageOpenError();
    }
}

/** What the sending device signs for one sealed message (handed to the binding's `signContent`). */
export async function messageSignaturePayload(
    binding: MessageBinding,
    sealed: Uint8Array
): Promise<Uint8Array> {
    const { conversationId, epoch, messageId, senderLeaf } = binding;
    infoOf(binding);
    const revision = revisionField(revisionOf(binding));
    const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", owned(sealed)));
    return canonical(
        LABEL,
        "signature",
        conversationId,
        BigInt(epoch).toString(),
        messageId,
        senderLeaf,
        ...revision,
        digest
    );
}

/**
 * Whether `signature` is the sending device's over this sealed message, under
 * its published MLS signature key (Ed25519, 32 bytes). False for anything that
 * does not verify, including a malformed key or signature.
 */
export async function verifyMessageSignature(
    signaturePublicKey: Uint8Array,
    binding: MessageBinding,
    sealed: Uint8Array,
    signature: Uint8Array
): Promise<boolean> {
    if (signaturePublicKey.length !== 32 || signature.length !== SIGNATURE_BYTES) return false;
    try {
        const signed = owned(
            concat(CONTENT_SIGNATURE_LABEL, await messageSignaturePayload(binding, sealed))
        );
        return await verifyEd25519(signaturePublicKey, signature, signed);
    } catch {
        return false;
    }
}

/** Who a history-key envelope is for: an account (its `AK`), or the organization key. */
export interface HistoryKeyBinding {
    readonly recipient: string;
    readonly conversationId: string;
    readonly epoch: bigint | number;
}

const historyBinding = (b: HistoryKeyBinding) => [
    b.recipient,
    b.conversationId,
    BigInt(b.epoch).toString()
];

/** `HK(c, e)` sealed to an account's X-Wing public key, bound to account, conversation and epoch (the unsigned format). */
export async function sealHistoryKey(
    recipientPublicKey: Uint8Array,
    historyKey: Uint8Array,
    binding: HistoryKeyBinding
): Promise<Uint8Array> {
    if (historyKey.length !== HISTORY_KEY_BYTES) throw new RangeError("A history key is 32 bytes");
    return sealHybrid(recipientPublicKey, historyKey, HISTORY_KEY_PURPOSE, historyBinding(binding));
}

/** Open an unsigned history-key envelope with the account's private X-Wing key. */
export async function openHistoryKey(
    recipientPrivateKey: CryptoKey,
    envelope: Uint8Array,
    binding: HistoryKeyBinding
): Promise<Uint8Array> {
    const key = await openHybrid(
        recipientPrivateKey,
        envelope,
        HISTORY_KEY_PURPOSE,
        historyBinding(binding)
    );
    if (key.length !== HISTORY_KEY_BYTES) throw new MessageOpenError();
    return key;
}

/**
 * Signed history-key envelopes: the hybrid envelope above, followed by the
 * device that sealed it and that device's signature over it, so a reader - and
 * the delivery service, before it stores one - can check who wrote it.
 *
 *     envelope = 0x02 || hybrid || len(1) || signer address || signer key(32) || signature(64)
 *     signed   = CONTENT_SIGNATURE_LABEL || canonical(LABEL, "history-key", recipient, conversation, epoch,
 *                                                   signer address, signer key, SHA-256(hybrid))
 *
 * The signer is the sealing device's MLS signature key (Ed25519), made by the
 * binding's `signContent` under its own purpose, so it never verifies as a
 * message signature or the reverse. The signature checking out says only that
 * the key embedded in the envelope signed it; whether that key is one the
 * reader trusts (a leaf of its own copy of the group, the device the server
 * registered) is the caller's to decide. The unsigned format (a bare hybrid
 * envelope, first byte 1) still opens, with no signer.
 */
export const SIGNED_HISTORY_ENVELOPE = 2;
/** A hybrid envelope of a 32-byte history key: header, X-Wing encapsulation, the key and its tag. */
const HYBRID_HISTORY_BYTES = 7 + 1120 + HISTORY_KEY_BYTES + TAG_BYTES;
const MAX_SIGNER_BYTES = 255;

/** Who sealed a signed envelope: a device address (`${userId}/${device}`) and its signature key. */
export interface HistoryKeySigner {
    readonly address: string;
    readonly signatureKey: Uint8Array;
}

/** What a signing device hands `sealSignedHistoryKey`: its address and key, and its `signContent`. */
export interface HistoryKeySigning extends HistoryKeySigner {
    sign(payload: Uint8Array): Uint8Array | Promise<Uint8Array>;
}

async function historySignaturePayload(
    binding: HistoryKeyBinding,
    signer: HistoryKeySigner,
    hybrid: Uint8Array
): Promise<Uint8Array> {
    const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", owned(hybrid)));
    return canonical(
        LABEL,
        "history-key",
        ...historyBinding(binding),
        signer.address,
        signer.signatureKey,
        digest
    );
}

interface ParsedSigned {
    readonly hybrid: Uint8Array;
    readonly signer: HistoryKeySigner;
    readonly signature: Uint8Array;
}

function parseSigned(envelope: Uint8Array): ParsedSigned | null {
    if (envelope[0] !== SIGNED_HISTORY_ENVELOPE) return null;
    let at = 1;
    const hybrid = envelope.subarray(at, at + HYBRID_HISTORY_BYTES);
    at += HYBRID_HISTORY_BYTES;
    const length = envelope[at];
    if (hybrid.length !== HYBRID_HISTORY_BYTES || length === undefined || length === 0) return null;
    at += 1;
    if (envelope.length !== at + length + 32 + SIGNATURE_BYTES) return null;
    let address: string;
    try {
        address = new TextDecoder("utf-8", { fatal: true }).decode(
            envelope.subarray(at, at + length)
        );
    } catch {
        return null;
    }
    at += length;
    const signatureKey = envelope.slice(at, at + 32);
    const signature = envelope.slice(at + 32);
    return { hybrid, signer: { address, signatureKey }, signature };
}

async function signatureHolds(parsed: ParsedSigned, binding: HistoryKeyBinding): Promise<boolean> {
    try {
        const signed = owned(
            concat(
                CONTENT_SIGNATURE_LABEL,
                await historySignaturePayload(binding, parsed.signer, parsed.hybrid)
            )
        );
        return await verifyEd25519(parsed.signer.signatureKey, parsed.signature, signed);
    } catch {
        return false;
    }
}

/** `HK(c, e)` sealed to an account's X-Wing public key and signed by the sealing device (the format written now). */
export async function sealSignedHistoryKey(
    recipientPublicKey: Uint8Array,
    historyKey: Uint8Array,
    binding: HistoryKeyBinding,
    signer: HistoryKeySigning
): Promise<Uint8Array> {
    const address = new TextEncoder().encode(signer.address);
    if (!address.length || address.length > MAX_SIGNER_BYTES)
        throw new RangeError("A signer address is 1-255 bytes");
    if (signer.signatureKey.length !== 32) throw new RangeError("A signer key is 32 bytes");
    const hybrid = await sealHistoryKey(recipientPublicKey, historyKey, binding);
    const signature = await signer.sign(await historySignaturePayload(binding, signer, hybrid));
    if (signature.length !== SIGNATURE_BYTES) throw new RangeError("A signature is 64 bytes");
    return concat(
        Uint8Array.of(SIGNED_HISTORY_ENVELOPE),
        hybrid,
        Uint8Array.of(address.length),
        address,
        signer.signatureKey,
        signature
    );
}

/**
 * The signer of a signed envelope whose signature checks out under the key it
 * carries, without opening it (what the delivery service checks before it
 * stores one); null for an unsigned envelope or one whose signature fails.
 */
export async function signedHistoryKeySigner(
    envelope: Uint8Array,
    binding: HistoryKeyBinding
): Promise<HistoryKeySigner | null> {
    const parsed = parseSigned(envelope);
    return parsed && (await signatureHolds(parsed, binding)) ? parsed.signer : null;
}

/** A history key as opened from an envelope, with who signed it (null for the unsigned format). */
export interface OpenedHistoryKey {
    readonly key: Uint8Array;
    readonly signer: HistoryKeySigner | null;
}

/**
 * Open a history-key envelope in either format with the account's private
 * X-Wing key. A signed envelope opens only when its signature checks out under
 * the key it carries; one coarse error for every failure.
 */
export async function openHistoryKeyEnvelope(
    recipientPrivateKey: CryptoKey,
    envelope: Uint8Array,
    binding: HistoryKeyBinding
): Promise<OpenedHistoryKey> {
    if (envelope[0] !== SIGNED_HISTORY_ENVELOPE)
        return { key: await openHistoryKey(recipientPrivateKey, envelope, binding), signer: null };
    const parsed = parseSigned(envelope);
    if (!parsed || !(await signatureHolds(parsed, binding))) throw new MessageOpenError();
    return {
        key: await openHistoryKey(recipientPrivateKey, parsed.hybrid, binding),
        signer: parsed.signer
    };
}

/**
 * A sealed poll vote (docs/chat-e2ee-mls.md, "Sealed votes"): which answers
 * one person picked, sealed under the conversation's `HK(c, e)` so the server
 * keeps one ballot per voter - one vote per person - without being able to
 * read what it says.
 *
 *     K, nonce = HKDF-SHA256(HK, salt = fresh 16 bytes,
 *                            info = canonical(LABEL, "ballot", conversation, epoch, poll, ballot, voter))
 *     sealed   = version(2) || salt || AES-256-GCM(K, nonce, picks, aad = version || salt || info)
 *
 * `ballot` is a fresh random id for every ballot cast, so the derivation is
 * unique even for two anonymous ballots in one epoch. `voter` is the voter's
 * account id on a public poll, so a ballot moved to another voter's row does
 * not open; empty on an anonymous one, which must open without naming anybody.
 * The picks are a fixed three bytes (`encodeBallot`), so the length of a
 * ballot says nothing about how many answers it holds.
 */
export interface BallotBinding {
    readonly conversationId: string;
    readonly epoch: bigint | number;
    /** The poll's message id. */
    readonly pollId: string;
    /** This ballot's own random id. */
    readonly ballotId: string;
    /** The voter's account id on a public poll; null on an anonymous one. */
    readonly voter: string | null;
}

const BALLOT_VERSION = 1;
/** Answers a poll takes at most, one bit each in a ballot. */
export const BALLOT_MAX_ANSWERS = 16;
/** The size of every sealed ballot written now. */
export const SEALED_BALLOT_BYTES = 1 + SEAL_SALT_BYTES + 3 + TAG_BYTES;
/** The size of a ballot sealed before the per-seal salt: still taken and opened. */
export const LEGACY_SEALED_BALLOT_BYTES = 1 + 3 + TAG_BYTES;

/** Whether a sealed ballot's length is one a ballot comes in (either format). */
export function isSealedBallotSize(length: number): boolean {
    return length === SEALED_BALLOT_BYTES || length === LEGACY_SEALED_BALLOT_BYTES;
}

function ballotInfo(binding: BallotBinding): Uint8Array<ArrayBuffer> {
    const { conversationId, epoch, pollId, ballotId, voter } = binding;
    if (!conversationId || !pollId || !ballotId)
        throw new RangeError("A ballot names its conversation, poll and id");
    if (BigInt(epoch) < 0n) throw new RangeError("The epoch is not negative");
    return owned(
        canonical(
            LABEL,
            "ballot",
            conversationId,
            BigInt(epoch).toString(),
            pollId,
            ballotId,
            voter ?? ""
        )
    );
}

/** The answer positions picked, as the fixed-size plaintext of a ballot. */
export function encodeBallot(picks: readonly number[]): Uint8Array {
    let mask = 0;
    for (const at of picks) {
        if (!Number.isInteger(at) || at < 0 || at >= BALLOT_MAX_ANSWERS)
            throw new RangeError("An answer position is 0-15");
        mask |= 1 << at;
    }
    return Uint8Array.of(BALLOT_VERSION, mask & 0xff, (mask >> 8) & 0xff);
}

/** The positions a ballot's plaintext picks, ascending; null for one that is not a ballot. */
export function decodeBallot(bytes: Uint8Array): number[] | null {
    if (bytes.length !== 3 || bytes[0] !== BALLOT_VERSION) return null;
    const mask = bytes[1]! | (bytes[2]! << 8);
    const picks: number[] = [];
    for (let at = 0; at < BALLOT_MAX_ANSWERS; at += 1) if (mask & (1 << at)) picks.push(at);
    return picks;
}

/** Seal a ballot's plaintext (`encodeBallot`) under `HK`. */
export async function sealBallot(
    historyKey: Uint8Array,
    binding: BallotBinding,
    plaintext: Uint8Array
): Promise<Uint8Array> {
    return sealUnder(historyKey, ballotInfo(binding), plaintext);
}

/**
 * Sealed reactions (docs/chat-e2ee-mls.md, "Sealed reactions"): the emoji one
 * person has on one message, sealed under the conversation's `HK(c, e)` so the
 * server keeps one opaque row per person and message and never learns which
 * emoji. Like a Signal or WhatsApp reaction, it is an encrypted message that
 * names its target; unlike theirs it is a set, because a Polaris message takes
 * several emoji from one person.
 *
 *     K, nonce = HKDF-SHA256(HK, salt = fresh 16 bytes,
 *                            info = canonical(LABEL, "reactions", conversation, epoch, message, set, reactor))
 *     sealed   = version(2) || salt || AES-256-GCM(K, nonce, emoji set, aad = version || salt || info)
 *
 * `set` is a fresh random id every time the set is sealed, and `reactor` the
 * account the row is for, so a set moved to another message or person does not
 * open. The plaintext is padded to a fixed size (`encodeReactions`), so a row's
 * length says nothing about how many emoji it holds - but for a person whose
 * emoji outgrow the first size: their set doubles until it fits, so its length
 * says which size it took, never which emoji.
 */
export interface ReactionsBinding {
    readonly conversationId: string;
    readonly epoch: bigint | number;
    /** The message reacted to. */
    readonly messageId: string;
    /** This sealing's own random id. */
    readonly setId: string;
    /** The account whose reactions these are. */
    readonly reactor: string;
}

const REACTIONS_VERSION = 1;
/**
 * The plaintext sizes a set comes in: the first, then each double of it up to
 * the last. The clear path never capped a person's emoji on a message, so a set
 * takes the smallest size its emoji fit rather than refusing more: nearly every
 * set is the first size (some 400 ordinary emoji, 27 of a space's own), and the
 * sweep (`annotation-sweep.ts`) carries a person's clear reactions over whole
 * however many they put on.
 */
const REACTIONS_PLAINTEXT_BYTES = 2048;
const REACTIONS_SIZE_STEPS = 9;
const REACTIONS_PLAINTEXT_MAX = REACTIONS_PLAINTEXT_BYTES << REACTIONS_SIZE_STEPS;
/** Version byte and a four-byte count. */
const REACTIONS_HEADER_BYTES = 5;
/** The longest emoji (or custom emoji token) a set holds, in UTF-8 bytes: what its length byte holds. */
export const REACTION_MAX_BYTES = 255;

/** The plaintext size one person's emoji (each once) seal to, or null when one is empty or too long or they outgrow the largest. */
function reactionsPlaintextBytes(unique: readonly string[]): number | null {
    let size = REACTIONS_HEADER_BYTES;
    const encoder = new TextEncoder();
    for (const one of unique) {
        const bytes = encoder.encode(one).length;
        if (bytes === 0 || bytes > REACTION_MAX_BYTES) return null;
        size += 1 + bytes;
    }
    for (let bucket = REACTIONS_PLAINTEXT_BYTES; bucket <= REACTIONS_PLAINTEXT_MAX; bucket *= 2)
        if (size <= bucket) return bucket;
    return null;
}

/** Whether one person's emoji (each once) seal as one set: none empty or too long, and all of them within the largest size. */
export function reactionsFit(emoji: readonly string[]): boolean {
    return reactionsPlaintextBytes([...new Set(emoji)]) !== null;
}

/** Whether a plaintext length is one of the sizes a set comes in. */
function isReactionsPlaintextSize(length: number): boolean {
    for (let bucket = REACTIONS_PLAINTEXT_BYTES; bucket <= REACTIONS_PLAINTEXT_MAX; bucket *= 2)
        if (length === bucket) return true;
    return false;
}

/** The size of a sealed reaction set at the first size, as sealed now: what nearly every one is. */
export const SEALED_REACTIONS_BYTES = 1 + SEAL_SALT_BYTES + REACTIONS_PLAINTEXT_BYTES + TAG_BYTES;

/**
 * Whether a sealed set's length is one a set comes in (either format), no
 * larger than `maxPlaintext` (the largest size by default). The two formats'
 * sizes never coincide: each is a power-of-two multiple of 2048 plus 17 or 33.
 */
export function isSealedReactionsSize(
    length: number,
    maxPlaintext: number = REACTIONS_PLAINTEXT_MAX
): boolean {
    return [1 + SEAL_SALT_BYTES + TAG_BYTES, 1 + TAG_BYTES].some((overhead) => {
        const plaintext = length - overhead;
        return plaintext <= maxPlaintext && isReactionsPlaintextSize(plaintext);
    });
}

function reactionsInfo(binding: ReactionsBinding): Uint8Array<ArrayBuffer> {
    const { conversationId, epoch, messageId, setId, reactor } = binding;
    if (!conversationId || !messageId || !setId || !reactor)
        throw new RangeError("A reaction set names its conversation, message, id and person");
    if (BigInt(epoch) < 0n) throw new RangeError("The epoch is not negative");
    return owned(
        canonical(
            LABEL,
            "reactions",
            conversationId,
            BigInt(epoch).toString(),
            messageId,
            setId,
            reactor
        )
    );
}

/** A set of emoji as the padded plaintext of a sealed reaction set (the smallest size they fit); duplicates are kept once. */
export function encodeReactions(emoji: readonly string[]): Uint8Array {
    const unique = [...new Set(emoji)];
    const size = reactionsPlaintextBytes(unique);
    if (size === null) throw new RangeError("Those reactions do not fit one sealed set");
    const out = new Uint8Array(size);
    out[0] = REACTIONS_VERSION;
    new DataView(out.buffer).setUint32(1, unique.length);
    let at = REACTIONS_HEADER_BYTES;
    const encoder = new TextEncoder();
    for (const one of unique) {
        const bytes = encoder.encode(one);
        out[at] = bytes.length;
        out.set(bytes, at + 1);
        at += 1 + bytes.length;
    }
    return out;
}

/** The emoji of a reaction set's plaintext, in the order sealed; null for one that is not a set. */
export function decodeReactions(bytes: Uint8Array): string[] | null {
    if (!isReactionsPlaintextSize(bytes.length) || bytes[0] !== REACTIONS_VERSION) return null;
    const count = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint32(1);
    const out: string[] = [];
    let at = REACTIONS_HEADER_BYTES;
    const decoder = new TextDecoder("utf-8", { fatal: true });
    try {
        for (let n = 0; n < count; n += 1) {
            if (at >= bytes.length) return null;
            const length = bytes[at]!;
            if (length === 0 || at + 1 + length > bytes.length) return null;
            out.push(decoder.decode(bytes.subarray(at + 1, at + 1 + length)));
            at += 1 + length;
        }
    } catch {
        return null;
    }
    // The padding is zeros: anything else is not a set this code sealed.
    for (; at < bytes.length; at += 1) if (bytes[at] !== 0) return null;
    return new Set(out).size === out.length ? out : null;
}

/** Seal a reaction set's plaintext (`encodeReactions`) under `HK`. */
export async function sealReactions(
    historyKey: Uint8Array,
    binding: ReactionsBinding,
    plaintext: Uint8Array
): Promise<Uint8Array> {
    return sealUnder(historyKey, reactionsInfo(binding), plaintext);
}

/** Open a reaction set sealed by `sealReactions` (either format); one coarse error for every failure. */
export async function openReactions(
    historyKey: Uint8Array,
    binding: ReactionsBinding,
    sealed: Uint8Array
): Promise<Uint8Array> {
    const overhead = overheadOf(sealed[0]);
    if (overhead === null || !isReactionsPlaintextSize(sealed.length - overhead))
        throw new MessageOpenError();
    return openUnder(historyKey, () => reactionsInfo(binding), sealed);
}

/** Open a ballot sealed by `sealBallot` (either format); one coarse error for every failure. */
export async function openBallot(
    historyKey: Uint8Array,
    binding: BallotBinding,
    sealed: Uint8Array
): Promise<Uint8Array> {
    return openUnder(historyKey, () => ballotInfo(binding), sealed);
}
