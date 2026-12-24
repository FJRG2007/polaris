/**
 * Account key rotation, server half (VULN-0058). A browser that holds the
 * current generation makes the next one and moves the account onto it in two
 * steps, each safe to repeat and safe to interrupt:
 *
 * 1. `startRotation` keeps the proposal: the new public keys, the current
 *    generation sealed under the new one, and the current generation's
 *    signature over the new keys (so only a holder of the current key can
 *    propose). Nothing the account uses changes. A second start replaces an
 *    uncommitted proposal - the device that made it may be gone for good.
 * 2. `commitRotation` takes the new generation's own signature over the same
 *    statement - proof that a device kept it - and in one transaction
 *    archives the current generation (`ChatAccountKeyGeneration`), publishes
 *    the new one, moves the password lock written for it into place and
 *    archives and replaces the Drive key when the proposal carries one. The
 *    key log gets the new generation right after.
 *
 * A commit repeated after it went through answers "committed" again, so a
 * browser that lost the answer finishes on its next try. Locks of the old
 * generation are left where they are: they open only the old generation,
 * which the new one carries anyway, and each is replaced the next time it is
 * used on a device holding the new key.
 *
 * Prior art: Keybase per-user keys (book.keybase.io/docs/teams/puk), Signal's
 * identity key change notice (signal.org/blog/safety-number-updates), MLS
 * credential updates (RFC 9420, section 12.1.2).
 */

import * as keyLog from "./key-log";
import { prisma } from "@polaris/db";
import { rotationStatement } from "@polaris/chat-crypto/generations";
import { verifyAsAccount } from "@polaris/chat-crypto/hybrid-signature";

/** Archived generations handed out in one read: far more than an account rotates. */
export const MAX_GENERATIONS = 256;

export interface RotationProposal {
    readonly fromVersion: number;
    readonly toVersion: number;
    readonly signPublicKey: Uint8Array;
    readonly hpkePublicKey: Uint8Array;
    readonly sealedUnderNext: Uint8Array;
    readonly handoverSignature: Uint8Array;
    readonly drive?: {
        readonly dkVersion: number;
        readonly signPublicKey: Uint8Array;
        readonly hpkePublicKey: Uint8Array;
        readonly envelope: Uint8Array;
        readonly rootEnvelope: Uint8Array;
        readonly sealedUnderNext: Uint8Array;
    };
}

export type StartResult = "started" | "no-key" | "stale" | "bad-signature" | "drive-stale";
export type CommitResult =
    "committed" | "no-rotation" | "stale" | "bad-signature" | "password-needed" | "drive-stale";

/** Whether `signature` is `publicKey`'s over `message`: Ed25519 under an Ed25519 key, both halves under a hybrid one. */
export async function verifiesAs(
    publicKey: Uint8Array,
    message: Uint8Array,
    signature: Uint8Array
): Promise<boolean> {
    return verifyAsAccount(
        new Uint8Array(publicKey),
        new Uint8Array(message),
        new Uint8Array(signature)
    );
}

const statementOf = (
    userId: string,
    proposal: {
        fromVersion: number;
        toVersion: number;
        signPublicKey: Uint8Array;
        hpkePublicKey: Uint8Array;
    }
) =>
    rotationStatement({
        userId,
        fromVersion: proposal.fromVersion,
        toVersion: proposal.toVersion,
        next: {
            signPublicKey: new Uint8Array(proposal.signPublicKey),
            hpkePublicKey: new Uint8Array(proposal.hpkePublicKey)
        }
    });

const sameBytes = (a: Uint8Array, b: Uint8Array) => Buffer.from(a).equals(Buffer.from(b));

/** Keep a proposal for the next generation. */
export async function startRotation(
    userId: string,
    proposal: RotationProposal
): Promise<StartResult> {
    const current = await prisma.chatAccountKey.findUnique({
        where: { userId },
        select: { akVersion: true, signPublicKey: true }
    });
    if (!current) return "no-key";
    if (proposal.fromVersion !== current.akVersion || proposal.toVersion !== current.akVersion + 1)
        return "stale";
    if (
        !(await verifiesAs(
            current.signPublicKey,
            statementOf(userId, proposal),
            proposal.handoverSignature
        ))
    )
        return "bad-signature";
    const drive = proposal.drive;
    const driveAccount = await prisma.driveE2eeAccount.findUnique({
        where: { userId },
        select: { dkVersion: true }
    });
    // The Drive key is sealed under the account key: a rotation that left it behind would lock Drive out.
    if (driveAccount ? !drive || drive.dkVersion !== driveAccount.dkVersion + 1 : drive)
        return "drive-stale";
    const fields = {
        fromVersion: proposal.fromVersion,
        toVersion: proposal.toVersion,
        signPublicKey: Buffer.from(proposal.signPublicKey),
        hpkePublicKey: Buffer.from(proposal.hpkePublicKey),
        sealedUnderNext: Buffer.from(proposal.sealedUnderNext),
        handoverSignature: Buffer.from(proposal.handoverSignature),
        // A new proposal never inherits a password lock sealed for another key.
        passwordEnvelope: null,
        driveVersion: drive?.dkVersion ?? null,
        driveSignPublicKey: drive ? Buffer.from(drive.signPublicKey) : null,
        driveHpkePublicKey: drive ? Buffer.from(drive.hpkePublicKey) : null,
        driveEnvelope: drive ? Buffer.from(drive.envelope) : null,
        driveRootEnvelope: drive ? Buffer.from(drive.rootEnvelope) : null,
        driveSealedUnderNext: drive ? Buffer.from(drive.sealedUnderNext) : null
    };
    const existing = await prisma.chatAccountKeyRotation.findUnique({
        where: { userId },
        select: { signPublicKey: true, hpkePublicKey: true, toVersion: true }
    });
    // The same proposal again (a retried start) keeps the password lock already written for it.
    if (
        existing &&
        existing.toVersion === proposal.toVersion &&
        sameBytes(existing.signPublicKey, proposal.signPublicKey) &&
        sameBytes(existing.hpkePublicKey, proposal.hpkePublicKey)
    ) {
        const { passwordEnvelope: _kept, ...rest } = fields;
        await prisma.chatAccountKeyRotation.update({ where: { userId }, data: rest });
        return "started";
    }
    await prisma.chatAccountKeyRotation.upsert({
        where: { userId },
        create: { userId, ...fields },
        update: fields
    });
    return "started";
}

/** The rotation in progress, for the browser that resumes it. */
export async function pendingRotation(userId: string): Promise<{
    toVersion: number;
    signPublicKey: Uint8Array;
    hpkePublicKey: Uint8Array;
    hasPasswordLock: boolean;
} | null> {
    const row = await prisma.chatAccountKeyRotation.findUnique({
        where: { userId },
        select: {
            toVersion: true,
            signPublicKey: true,
            hpkePublicKey: true,
            passwordEnvelope: true
        }
    });
    return row
        ? {
              toVersion: row.toVersion,
              signPublicKey: row.signPublicKey,
              hpkePublicKey: row.hpkePublicKey,
              hasPasswordLock: row.passwordEnvelope !== null
          }
        : null;
}

/** The password lock for the proposed generation; only the OPAQUE unlock finish calls this. */
export async function putPendingPasswordLock(
    userId: string,
    akVersion: number,
    envelope: Uint8Array
): Promise<boolean> {
    const updated = await prisma.chatAccountKeyRotation.updateMany({
        where: { userId, toVersion: akVersion },
        data: { passwordEnvelope: Buffer.from(envelope) }
    });
    return updated.count > 0;
}

/** Move the account onto the proposed generation, given the new key's own signature. */
export async function commitRotation(
    userId: string,
    input: { toVersion: number; confirmation: Uint8Array }
): Promise<CommitResult> {
    const [current, pending, passwordLock] = await Promise.all([
        prisma.chatAccountKey.findUnique({
            where: { userId },
            select: { akVersion: true, signPublicKey: true, hpkePublicKey: true }
        }),
        prisma.chatAccountKeyRotation.findUnique({ where: { userId } }),
        prisma.chatAccountKeyLock.findUnique({
            where: { userId_kind_lockId: { userId, kind: "password", lockId: "password" } },
            select: { akVersion: true }
        })
    ]);
    if (!current) return "no-rotation";
    if (!pending) {
        // Already committed: the answer was lost, the account is on the version asked for.
        return current.akVersion === input.toVersion ? "committed" : "no-rotation";
    }
    if (pending.toVersion !== input.toVersion || pending.fromVersion !== current.akVersion)
        return "stale";
    if (
        !(await verifiesAs(pending.signPublicKey, statementOf(userId, pending), input.confirmation))
    )
        return "bad-signature";
    // An account that opens with its password must be able to after the rotation too.
    if (passwordLock && !pending.passwordEnvelope) return "password-needed";
    const drive = await prisma.driveE2eeAccount.findUnique({
        where: { userId },
        select: {
            dkVersion: true,
            signPublicKey: true,
            hpkePublicKey: true,
            rootEnvelope: true,
            rootSignature: true
        }
    });
    const driveReady =
        pending.driveVersion !== null &&
        pending.driveSignPublicKey &&
        pending.driveHpkePublicKey &&
        pending.driveEnvelope &&
        pending.driveRootEnvelope &&
        pending.driveSealedUnderNext;
    // A Drive key made or rotated since the start would be left sealed under the old generation.
    if (drive ? !driveReady || drive.dkVersion + 1 !== pending.driveVersion : driveReady)
        return "drive-stale";
    // One transaction, and the account key moves first: a concurrent commit that moved it already
    // leaves this one updating nothing, and the throw rolls every other write back with it.
    await prisma.$transaction(async (tx) => {
        const moved = await tx.chatAccountKey.updateMany({
            where: { userId, akVersion: current.akVersion },
            data: {
                akVersion: pending.toVersion,
                signPublicKey: pending.signPublicKey,
                hpkePublicKey: pending.hpkePublicKey,
                rotateRequestedAt: null
            }
        });
        if (moved.count !== 1) throw new Error("the account key moved while it was being rotated");
        await tx.chatAccountKeyGeneration.upsert({
            where: { userId_akVersion: { userId, akVersion: current.akVersion } },
            create: {
                userId,
                akVersion: current.akVersion,
                signPublicKey: current.signPublicKey,
                hpkePublicKey: current.hpkePublicKey,
                sealedUnderNext: pending.sealedUnderNext,
                handoverSignature: pending.handoverSignature
            },
            update: {
                sealedUnderNext: pending.sealedUnderNext,
                handoverSignature: pending.handoverSignature
            }
        });
        if (pending.passwordEnvelope)
            await tx.chatAccountKeyLock.upsert({
                where: { userId_kind_lockId: { userId, kind: "password", lockId: "password" } },
                create: {
                    userId,
                    kind: "password",
                    lockId: "password",
                    akVersion: pending.toVersion,
                    envelope: pending.passwordEnvelope
                },
                update: { akVersion: pending.toVersion, envelope: pending.passwordEnvelope }
            });
        if (drive && pending.driveVersion !== null) {
            const movedDrive = await tx.driveE2eeAccount.updateMany({
                where: { userId, dkVersion: drive.dkVersion },
                data: {
                    dkVersion: pending.driveVersion,
                    akVersion: pending.toVersion,
                    signPublicKey: pending.driveSignPublicKey!,
                    hpkePublicKey: pending.driveHpkePublicKey!,
                    envelope: pending.driveEnvelope!,
                    rootEnvelope: pending.driveRootEnvelope!,
                    // The new root envelope carries no signature yet: the next device to open Drive proves
                    // the carried-over root by the old generation's signature (kept below) and signs it.
                    rootSignature: null
                }
            });
            if (movedDrive.count !== 1)
                throw new Error("the Drive key moved while it was being rotated");
            await tx.driveE2eeKeyGeneration.upsert({
                where: { userId_dkVersion: { userId, dkVersion: drive.dkVersion } },
                create: {
                    userId,
                    dkVersion: drive.dkVersion,
                    signPublicKey: drive.signPublicKey,
                    hpkePublicKey: drive.hpkePublicKey,
                    rootEnvelope: drive.rootEnvelope,
                    rootSignature: drive.rootSignature,
                    sealedUnderNext: pending.driveSealedUnderNext!
                },
                update: { sealedUnderNext: pending.driveSealedUnderNext! }
            });
        }
        await tx.chatAccountKeyRotation.deleteMany({
            where: { userId, toVersion: pending.toVersion }
        });
    });
    // Into the key log at once; a failure here is repaired by the first proof anybody asks for.
    await keyLog
        .appendEntry({
            userId,
            akVersion: pending.toVersion,
            signPublicKey: new Uint8Array(pending.signPublicKey),
            hpkePublicKey: new Uint8Array(pending.hpkePublicKey)
        })
        .catch((caught: unknown) =>
            console.error(
                "polaris: a rotated account key could not be appended to the key log:",
                caught
            )
        );
    return "committed";
}

/** The account's replaced generations, newest first, and its Drive key's. */
export async function generations(userId: string) {
    const [account, drive] = await Promise.all([
        prisma.chatAccountKeyGeneration.findMany({
            where: { userId },
            orderBy: { akVersion: "desc" },
            take: MAX_GENERATIONS,
            select: {
                akVersion: true,
                signPublicKey: true,
                hpkePublicKey: true,
                sealedUnderNext: true,
                handoverSignature: true
            }
        }),
        prisma.driveE2eeKeyGeneration.findMany({
            where: { userId },
            orderBy: { dkVersion: "desc" },
            take: MAX_GENERATIONS,
            select: {
                dkVersion: true,
                signPublicKey: true,
                hpkePublicKey: true,
                rootEnvelope: true,
                rootSignature: true,
                sealedUnderNext: true
            }
        })
    ]);
    return { account, drive };
}

/** "Lost or compromised device": ask the owner's next visit to Security for a rotation. */
export async function requestRotation(userId: string): Promise<void> {
    await prisma.chatAccountKey.updateMany({
        where: { userId },
        data: { rotateRequestedAt: new Date() }
    });
}

export async function rotationRequested(userId: string): Promise<boolean> {
    const row = await prisma.chatAccountKey.findUnique({
        where: { userId },
        select: { rotateRequestedAt: true }
    });
    return Boolean(row?.rotateRequestedAt);
}
