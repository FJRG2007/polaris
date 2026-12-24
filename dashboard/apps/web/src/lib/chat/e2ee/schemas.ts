/**
 * Request bodies of the end-to-end encryption routes, shared by the browser and
 * the server. Every op is one variant of a discriminated union and every field
 * is bounded: OPAQUE messages and envelopes are base64url of a known size.
 */

import { z } from "zod";
import * as core from "@polaris/core";
import { viewOnceChoicesSchema } from "@/lib/chat/view-once-choice";

const BASE64URL = /^[A-Za-z0-9_-]+$/;

/** base64url text between the given byte lengths once decoded. */
function base64Url(minBytes: number, maxBytes: number) {
    return z
        .string()
        .min(Math.floor((minBytes * 4) / 3))
        .max(Math.ceil((maxBytes * 4) / 3))
        .regex(BASE64URL);
}

/** OPAQUE messages: the largest (a registration record) is under 200 bytes. */
const opaqueMessage = base64Url(16, 1024);
/** A lock envelope is exactly 82 bytes (2 + 32 + 32 + 16), 110 characters. */
const lockEnvelope = z.string().length(110).regex(BASE64URL);
const akVersion = z.number().int().min(1).max(0x7fffffff);
const email = z.string().trim().toLowerCase().email().max(320);
const loginId = z.string().uuid();
/** A WebAuthn credential id, base64url, as better-auth stores it. */
const credentialId = z.string().min(16).max(1366).regex(BASE64URL);

const passwordLock = z.object({ akVersion, envelope: lockEnvelope });

/** base64url of exactly `bytes` bytes, unpadded. */
const exactBytes = (bytes: number) =>
    z
        .string()
        .length(Math.ceil((bytes * 4) / 3))
        .regex(BASE64URL);
/** An account signature: Ed25519 (64 bytes) or hybrid Ed25519 + ML-DSA-65 (64 + 3309), `hybrid-signature.ts`. */
const accountSignature = z.union([exactBytes(64), exactBytes(3373)]);
/** An account's published signing key: Ed25519 (32 bytes) or the hybrid key a rotation publishes (32 + 1952). */
const accountSignPublicKey = z.union([exactBytes(32), exactBytes(1984)]);
/** The Drive key's next generation (drive/e2ee/schemas.ts sizes): DK under AK, root key to DK, old DK under new. */
const driveRotation = z.object({
    dkVersion: akVersion,
    signPublicKey: exactBytes(32),
    hpkePublicKey: exactBytes(1216),
    envelope: exactBytes(1 + 12 + 32 + 16),
    rootEnvelope: exactBytes(7 + 1120 + 32 + 16),
    sealedUnderNext: exactBytes(1 + 12 + 32 + 16)
});

export const signInBody = z.discriminatedUnion("op", [
    z.object({ op: z.literal("sign-in-start"), email, startLoginRequest: opaqueMessage }),
    z.object({
        op: z.literal("sign-in-finish"),
        loginId,
        finishLoginRequest: opaqueMessage
    }),
    z.object({ op: z.literal("adopt-start"), email, registrationRequest: opaqueMessage }),
    z.object({
        op: z.literal("adopt-finish"),
        email,
        // Checked against the account's current password hash, exactly as the
        // password sign-in this follows checked it moments earlier.
        password: z.string().min(1).max(1024),
        registrationRecord: opaqueMessage,
        // The profile the record was made with; a client from before v2 sends none.
        ksfVersion: z.union([z.literal(1), z.literal(2)]).default(1)
    }),
    z.object({ op: z.literal("verify-start"), email, startLoginRequest: opaqueMessage }),
    z.object({
        op: z.literal("verify-finish"),
        loginId,
        finishLoginRequest: opaqueMessage
    })
]);
export type SignInBody = z.infer<typeof signInBody>;

/** A share sealed to an account or to a request key: a hybrid envelope of 33 bytes, about 1.6k as text. */
const recoveryEnvelope = z.string().min(1500).max(2048).regex(BASE64URL);

/** A new device's id for one hand-over (`device-handover.ts`): 16 random bytes. */
const newDeviceId = z.string().length(22).regex(BASE64URL);
const requestId = z.string().uuid();
/** A device id: what the device made for itself, never an address or a path. */
export const deviceId = z
    .string()
    .min(8)
    .max(64)
    .regex(/^[A-Za-z0-9_-]+$/);
/**
 * A hand-over's answer: the QR hand-over's transfer, except that the approver is
 * named by its sealed-chat device id (`browserDeviceId`), not by a session id as
 * a scanned code's approver is - the strict UUID of `qrKeyTransferSchema` refused
 * every answer.
 */
const handoverTransfer = core.qrKeyTransferSchema.extend({ approverDeviceId: deviceId });
/** The code a person compared on both screens before approving, in strict mode. */
const handoverCode = z.string().regex(/^\d{4} \d{4} \d{4}$/);

export const keysBody = z.discriminatedUnion("op", [
    z.object({ op: z.literal("state") }),
    // New devices of an account (docs/chat-e2ee-mls.md, "New devices of an account").
    z.object({ op: z.literal("handover-request"), newDeviceId, publicKey: core.qrKeyOfferSchema }),
    z.object({ op: z.literal("handover-delivery"), requestId }),
    z.object({ op: z.literal("handover-pending") }),
    z.object({
        op: z.literal("handover-answer"),
        requestId,
        transfer: handoverTransfer,
        confirmedCode: handoverCode.optional()
    }),
    z.object({ op: z.literal("handover-deny"), requestId }),
    z.object({ op: z.literal("handover-remove"), requestId }),
    z.object({ op: z.literal("handover-keep"), requestId }),
    z.object({ op: z.literal("device-trust") }),
    z.object({
        op: z.literal("set-device-trust"),
        mode: z.enum(["convenient", "strict"]),
        revision: z.number().int().min(1).max(0x7fffffff),
        akVersion,
        signature: accountSignature
    }),
    z.object({
        op: z.literal("create-account-key"),
        akVersion,
        signPublicKey: z.string().length(43).regex(BASE64URL),
        hpkePublicKey: z.string().length(1622).regex(BASE64URL)
    }),
    z.object({
        op: z.literal("put-passkey-lock"),
        lockId: credentialId,
        akVersion,
        envelope: lockEnvelope
    }),
    // Account key rotation (account-key-rotation.ts).
    z.object({
        op: z.literal("rotate-start"),
        fromVersion: akVersion,
        toVersion: akVersion,
        signPublicKey: accountSignPublicKey,
        hpkePublicKey: exactBytes(1216),
        sealedUnderNext: lockEnvelope,
        handoverSignature: accountSignature,
        drive: driveRotation.optional()
    }),
    z.object({
        op: z.literal("rotate-commit"),
        toVersion: akVersion,
        confirmation: accountSignature
    }),
    z.object({ op: z.literal("rotation-state") }),
    z.object({ op: z.literal("generations") }),
    z.object({ op: z.literal("delete-passkey-lock"), lockId: credentialId }),
    z.object({ op: z.literal("unlock-start"), startLoginRequest: opaqueMessage }),
    z.object({
        op: z.literal("unlock-finish"),
        loginId,
        finishLoginRequest: opaqueMessage,
        passwordLock: passwordLock.optional()
    }),
    // Proving the current password to a server action, without the password.
    z.object({ op: z.literal("proof-start"), startLoginRequest: opaqueMessage }),
    // A new password: registration, then a login against the record it made.
    z.object({ op: z.literal("set-start"), registrationRequest: opaqueMessage }),
    z.object({
        op: z.literal("set-verify"),
        registrationRecord: opaqueMessage,
        ksfVersion: z.union([z.literal(1), z.literal(2)]),
        startLoginRequest: opaqueMessage
    }),
    // The personal recovery kit: the account key sealed under the owner's own
    // recovery code (chat-crypto `recovery-code`), stored and handed back to
    // that account only. Replacing it is what retires the previous code.
    z.object({ op: z.literal("put-recovery-code"), akVersion, envelope: lockEnvelope }),
    z.object({ op: z.literal("recovery-code-envelope") }),
    // Retired: organization (quorum) recovery. Still parsed so an older tab
    // gets a plain "retired" answer instead of "invalid"; never served.
    z.object({ op: z.literal("recovery-state") }),
    z.object({
        op: z.literal("put-recovery-shares"),
        akVersion,
        splitId: z.string().uuid(),
        threshold: z.number().int().min(1).max(3),
        scope: z.string().regex(/^(instance|org:[0-9a-f-]{36})$/),
        shares: z
            .array(
                z.object({
                    custodianId: z.string().uuid(),
                    custodianAkVersion: akVersion,
                    envelope: recoveryEnvelope
                })
            )
            .min(1)
            .max(3)
    }),
    z.object({ op: z.literal("recovery-own") }),
    z.object({
        op: z.literal("recovery-open"),
        requesterKey: z.string().length(1622).regex(BASE64URL)
    }),
    z.object({ op: z.literal("recovery-inbox") }),
    z.object({
        op: z.literal("recovery-approve"),
        requestId: z.string().uuid(),
        envelope: recoveryEnvelope
    }),
    z.object({ op: z.literal("recovery-decline"), requestId: z.string().uuid() }),
    z.object({ op: z.literal("recovery-complete"), requestId: z.string().uuid() }),
    // The organization recovery key of each scope this account is a custodian
    // of, and storing a scope's first one (its seed split like an account key).
    z.object({ op: z.literal("recovery-key-state") }),
    z.object({
        op: z.literal("put-recovery-key"),
        id: z.string().uuid(),
        scope: z.string().regex(/^(instance|org:[0-9a-f-]{36})$/),
        hpkePublicKey: z.string().length(1622).regex(BASE64URL),
        threshold: z.number().int().min(1).max(3),
        // The creator's Ed25519 signature over the key's statement (64 bytes); older browsers send none.
        signature: accountSignature.optional(),
        shares: z
            .array(
                z.object({
                    custodianId: z.string().uuid(),
                    custodianAkVersion: akVersion,
                    envelope: recoveryEnvelope
                })
            )
            .min(1)
            .max(3)
    }),
    // Opening a scope's recovery key with a quorum (recovery-opening.ts): raise
    // one, release or decline a seed share, then the opener's browser reads the
    // history sealed to it, seals it to the members missing it, splits the seed
    // again when the custodians changed, and closes the opening.
    z.object({
        op: z.literal("recovery-key-open"),
        keyId: z.string().uuid(),
        requesterKey: z.string().length(1622).regex(BASE64URL)
    }),
    z.object({
        op: z.literal("recovery-key-release"),
        openingId: z.string().uuid(),
        envelope: recoveryEnvelope
    }),
    z.object({ op: z.literal("recovery-key-decline"), openingId: z.string().uuid() }),
    z.object({
        op: z.literal("recovery-key-work"),
        openingId: z.string().uuid(),
        after: z.string().uuid().nullable()
    }),
    z.object({
        op: z.literal("recovery-key-seal"),
        openingId: z.string().uuid(),
        envelopes: z
            .array(
                z.object({
                    channelId: z.string().uuid(),
                    epoch: z.string().regex(/^[0-9]{1,20}$/),
                    recipient: z.string().uuid(),
                    envelope: base64Url(64, 4096)
                })
            )
            .min(1)
            .max(200)
    }),
    z.object({
        op: z.literal("recovery-key-resplit"),
        openingId: z.string().uuid(),
        splitId: z.string().uuid(),
        threshold: z.number().int().min(1).max(3),
        shares: z
            .array(
                z.object({
                    custodianId: z.string().uuid(),
                    custodianAkVersion: akVersion,
                    envelope: recoveryEnvelope
                })
            )
            .min(1)
            .max(3)
    }),
    z.object({ op: z.literal("recovery-key-complete"), openingId: z.string().uuid() })
]);
export type KeysBody = z.infer<typeof keysBody>;

/** MLS wire objects: a key package or Welcome at 1,000 members stays far under 1 MiB. */
const mlsBytes = base64Url(1, 1024 * 1024);
/**
 * A large group's ratchet tree travels apart from its GroupInfo and Welcomes,
 * in parts of this many bytes; at the hybrid suite a filled tree weighs about
 * 2.6 KB a member, so 64 parts hold a tree of some 12,000 members.
 */
export const TREE_PART_BYTES = 512 * 1024;
export const MAX_TREE_PARTS = 64;
const treeParts = z.number().int().min(1).max(MAX_TREE_PARTS);
/** The most stuck rows one `report-stuck` names; a larger count is said as this. */
export const MAX_STUCK_ROWS = 100_000;
/**
 * The one suite the delivery service accepts: hybrid post-quantum 0x004F
 * (X25519 + ML-KEM-768). polaris_core::mls also speaks RFC 9420's classic
 * 0x0001 for its own tests, but no client publishes it, and a group or key
 * package on it would let one modified client move a conversation off
 * post-quantum keys, so it is refused here rather than stored.
 */
const ciphersuite = z.literal(0x004f);
const epoch = z.string().regex(/^\d{1,19}$/);
const channelId = z.string().uuid();
/** A search segment's stretch number or generation. */
const segmentSeq = z.number().int().min(0).max(0x7fffffff);
/** `${userId}/${device}`, as the delivery service addresses a device. */
const deviceAddressText = z
    .string()
    .max(110)
    .regex(/^[0-9a-f-]{36}\/[A-Za-z0-9_-]{8,64}$/);

export const mlsBody = z.discriminatedUnion("op", [
    z.object({
        op: z.literal("register-device"),
        device: deviceId,
        signatureKey: base64Url(32, 2048),
        e2eeVersion: z.number().int().min(1).max(1000),
        // The suite whose unclaimed key packages the answer counts; older callers sent none.
        ciphersuite: ciphersuite.default(0x004f),
        // Whether the device holds the account's chat key (BUG-0232); only words the new-device alert, older callers sent none.
        holdsAccountKey: z.boolean().optional()
    }),
    z.object({
        op: z.literal("publish-key-packages"),
        device: deviceId,
        ciphersuite,
        keyPackages: z.array(mlsBytes).min(1).max(100),
        lastResort: z.boolean().default(false)
    }),
    z.object({
        op: z.literal("claim-key-packages"),
        channelId,
        userIds: z.array(z.string().uuid()).min(1).max(100),
        ciphersuite
    }),
    // The public account keys of conversation members, to seal history keys to.
    z.object({
        op: z.literal("account-keys"),
        channelId,
        userIds: z.array(z.string().uuid()).min(1).max(100)
    }),
    // Every member's public account key, a page at a time: the committer seals each epoch's history key to all of them.
    z.object({
        op: z.literal("member-account-keys"),
        channelId,
        after: z.string().uuid().optional()
    }),
    // The signed organization recovery keys of the scopes the conversation's members belong to: the committer
    // seals each epoch's history key to them too (`ork:<id>`), after checking each statement and its signer.
    z.object({ op: z.literal("recovery-keys"), channelId }),
    // Members whose account key has no envelope of a key the server sealed and forgot (the migrated history's, a
    // sweep's) yet, asked by one who holds it. `upTo`: the `next` of the previous page (older callers sent none).
    z.object({ op: z.literal("legacy-key-gaps"), channelId, upTo: epoch.optional() }),
    // Members who joined before an epoch's messages were sent but whose account key came after its key was sealed,
    // asked by one who holds that key, so it seals the key to them (`shareEpochKeys`, BUG-0103).
    z.object({ op: z.literal("history-key-gaps"), channelId }),
    // The caller is waiting for the keys of these epochs: the members holding them are told at once.
    z.object({
        op: z.literal("request-history-keys"),
        channelId,
        epochs: z.array(epoch).min(1).max(20)
    }),
    // Sealed rows that waited on the caller's device past the bound and still did not open (BUG-0232): how many,
    // and whether the device holds the account key. Logged per account and conversation; never content or keys.
    z.object({
        op: z.literal("report-stuck"),
        channelId,
        device: deviceId,
        rows: z.number().int().min(1).max(MAX_STUCK_ROWS),
        holdsAccountKey: z.boolean()
    }),
    // The accounts holding a leaf in the caller's copy of the group: which have left, and who is in but has no leaf.
    // `devices`: the leaves of those accounts other than the caller's own (older callers sent none): which are retired.
    z.object({
        op: z.literal("roster"),
        channelId,
        accounts: z.array(z.string().uuid()).min(1).max(1000),
        devices: z.array(deviceAddressText).max(1000).default([]),
        ciphersuite
    }),
    // The session's own device leaves: its account signed out of this browser.
    z.object({ op: z.literal("retire-device"), device: deviceId }),
    // One page of the sealed conversations the caller is in (each has an MLS group), in id order after `after`:
    // what a device walks to take a lost device's leaves out of every group without waiting for a send.
    z.object({ op: z.literal("my-groups"), after: z.string().uuid().optional() }),
    // Whether signing this browser's device out would leave the account's sealed history with nowhere to be read
    // (`signOutRisk`): how many other devices of the account are in use, and whether it is in any sealed conversation.
    z.object({ op: z.literal("sign-out-risk"), device: deviceId }),
    z.object({ op: z.literal("group"), channelId }),
    z.object({
        op: z.literal("create-group"),
        channelId,
        groupId: base64Url(16, 256),
        ciphersuite,
        groupInfo: mlsBytes
    }),
    z.object({
        op: z.literal("commit"),
        channelId,
        device: deviceId,
        epoch,
        commit: mlsBytes,
        groupInfo: mlsBytes,
        welcomes: z
            .array(z.object({ recipient: deviceAddressText, welcome: mlsBytes }))
            .max(100)
            .default([]),
        // The new epoch's tree, left out of the GroupInfo and Welcomes, staged by this device in this many parts
        // (`put-tree-part`) before the commit. Older callers and small groups send none.
        treeParts: treeParts.optional()
    }),
    // One part of the ratchet tree of `epoch` (the epoch the caller's next commit moves the group into); `part`
    // below `parts` is checked by the handler.
    z.object({
        op: z.literal("put-tree-part"),
        channelId,
        device: deviceId,
        epoch,
        part: z
            .number()
            .int()
            .min(0)
            .max(MAX_TREE_PARTS - 1),
        parts: treeParts,
        bytes: base64Url(1, TREE_PART_BYTES)
    }),
    // One part of the tree kept for `epoch`: a Welcome's (its event's epoch) or the latest, for an external join.
    z.object({
        op: z.literal("ratchet-tree"),
        channelId,
        epoch,
        part: z
            .number()
            .int()
            .min(0)
            .max(MAX_TREE_PARTS - 1)
            .default(0)
    }),
    z.object({
        op: z.literal("application"),
        channelId,
        device: deviceId,
        epoch,
        payload: mlsBytes
    }),
    z.object({ op: z.literal("events"), channelId, device: deviceId, after: epoch.default("0") }),
    z.object({
        op: z.literal("put-history-keys"),
        channelId,
        epoch,
        envelopes: z
            .array(
                z.object({
                    recipient: z.string().regex(/^(ork:)?[0-9a-f-]{36}$/),
                    envelope: base64Url(64, 4096)
                })
            )
            .min(1)
            .max(100)
    }),
    z.object({ op: z.literal("history-keys"), channelId, from: epoch.default("0") }),
    // A chat message sealed under the epoch's history key, signed by the device.
    z.object({
        op: z.literal("send-sealed"),
        channelId,
        device: deviceId,
        clientKey: z.string().uuid(),
        parentId: z.string().uuid().nullable().optional(),
        replyToId: z.string().uuid().nullable().optional(),
        // Files sealed in this browser and staged with `?sealed=1`, named (with their keys) inside the seal.
        uploads: z.array(z.string().uuid()).min(1).max(25).optional(),
        // Which of those uploads are to be seen once, by position, with the timer each was given
        // (metadata the server needs to refuse a second opening and purge; the file's key stays in the seal).
        viewOnce: viewOnceChoicesSchema.optional(),
        // A poll whose question and answers are in the seal: only how many answers, and its rules.
        poll: z
            .object({
                options: z.number().int().min(core.MIN_POLL_OPTIONS).max(core.MAX_POLL_OPTIONS),
                multiple: z.boolean(),
                hideResults: z.boolean(),
                // Absent from a tab still on the build before the choice: anonymous, which publishes nothing.
                anonymous: z.boolean().default(true),
                hours: core.chatPollCreateSchema.shape.hours
            })
            .strict()
            .optional(),
        // A new forum post whose title is in the seal: only its tags, which the forum's list filters on.
        forum: z
            .object({ tagIds: core.chatForumPostFieldsSchema.shape.tagIds })
            .strict()
            .optional(),
        epoch,
        senderLeaf: z.number().int().min(0).max(0xffffffff),
        ciphertext: base64Url(17, 256 * 1024),
        signature: base64Url(64, 64),
        // Sealed without catching up first (BUG-0224): the caller's roster, as `roster` takes it. Stored only
        // when `epoch` is the group's current one and the roster asks nothing of it; otherwise refused
        // (`staleEpoch`, `rosterChanged`), and the caller catches up and seals again.
        current: z
            .object({
                accounts: z.array(z.string().uuid()).min(1).max(1000),
                devices: z.array(deviceAddressText).max(1000),
                ciphersuite
            })
            .strict()
            .optional()
    }),
    // A new version of one of the caller's sealed messages, sealed and signed the same way.
    z.object({
        op: z.literal("edit-sealed"),
        channelId,
        device: deviceId,
        messageId: z.string().uuid(),
        epoch,
        senderLeaf: z.number().int().min(0).max(0xffffffff),
        // The version this one is: the stored one's revision plus one.
        revision: z.number().int().min(1).max(0x7fffffff),
        ciphertext: base64Url(17, 256 * 1024),
        signature: base64Url(64, 64)
    }),
    // A sealed message written now and sent later: what `send-sealed` takes (no poll, no forum post) and when it goes.
    z.object({
        op: z.literal("schedule-sealed"),
        channelId,
        device: deviceId,
        clientKey: z.string().uuid(),
        parentId: z.string().uuid().nullable().optional(),
        replyToId: z.string().uuid().nullable().optional(),
        uploads: z.array(z.string().uuid()).min(1).max(25).optional(),
        sendAt: core.chatScheduleSchema.shape.sendAt,
        epoch,
        senderLeaf: z.number().int().min(0).max(0xffffffff),
        ciphertext: base64Url(17, 256 * 1024),
        signature: base64Url(64, 64)
    }),
    // One of the caller's sealed scheduled messages sealed again at the conversation's current epoch.
    z.object({
        op: z.literal("reseal-scheduled"),
        channelId,
        device: deviceId,
        scheduledId: z.string().uuid(),
        epoch,
        senderLeaf: z.number().int().min(0).max(0xffffffff),
        ciphertext: base64Url(17, 256 * 1024),
        signature: base64Url(64, 64)
    }),
    z.object({
        op: z.literal("read-sealed"),
        channelId,
        messageIds: z.array(z.string().uuid()).min(1).max(100)
    }),
    // Shared search segments (docs/chat-e2ee-mls.md, "Shared search segments").
    z.object({
        op: z.literal("claim-index-build"),
        channelId,
        device: deviceId,
        epoch,
        seq: segmentSeq
    }),
    z.object({
        op: z.literal("index-stretch"),
        channelId,
        epoch,
        afterId: z.string().uuid().nullable().default(null)
    }),
    z.object({
        op: z.literal("put-index-segment"),
        channelId,
        device: deviceId,
        epoch,
        seq: segmentSeq,
        generation: segmentSeq,
        base: z.boolean(),
        messages: z.number().int().min(1).max(5_000),
        lastId: z.string().uuid().nullable().default(null),
        nonce: base64Url(12, 12),
        // A padded body (4 KiB to 512 KiB) and its 16-byte tag.
        ciphertext: base64Url(4 * 1024 + 16, 512 * 1024 + 16),
        signature: base64Url(64, 64)
    }),
    // Every conversation's segments the account may read, or one conversation's (one epoch's).
    z.object({
        op: z.literal("index-segments"),
        channelId: channelId.optional(),
        epoch: epoch.optional(),
        before: z.string().datetime().optional()
    }),
    z.object({
        op: z.literal("index-segment"),
        channelId,
        epoch,
        seq: segmentSeq,
        generation: segmentSeq
    })
]);
export type MlsBody = z.infer<typeof mlsBody>;

/**
 * The second half of an OPAQUE login a server action finishes itself: a proof of
 * the current password (`proof-start`) or the verification of a new one
 * (`set-verify`). `finishLoginRequest` is absent when the client's own finish
 * failed - a wrong password - so the server still spends and counts the attempt.
 */
export const opaqueFinish = z.object({ loginId, finishLoginRequest: opaqueMessage.optional() });
export type OpaqueFinish = z.infer<typeof opaqueFinish>;

/** Where an action used to take the account password: the password itself (an
 *  older client, an account not on OPAQUE yet) or a proof of it. */
export const passwordOrProof = z.union([z.string().min(1, "Password is required"), opaqueFinish]);
