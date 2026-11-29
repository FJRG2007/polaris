/**
 * What the server keeps about an account key: its two public halves and the
 * envelopes that seal it under each lock. All of it is opaque here - there is
 * no key on the server that opens any envelope - and every read and write is
 * scoped to the signed-in account by the caller.
 *
 * The password envelope is the one that is never simply read: it is handed out
 * only by a successful OPAQUE finish (sign-in, adoption verify or unlock), and
 * only written there too, alongside the proof, so a stolen session cookie gets
 * nothing to guess passwords against offline and cannot plant a bad envelope.
 */

import { prisma, Prisma } from "@polaris/db";
import * as keyLog from "./key-log";

export const PASSWORD_LOCK_ID = "password";
/** The one recovery-code lock of an account (chat-crypto `RECOVERY_CODE_LOCK_ID`). */
export const RECOVERY_CODE_LOCK_ID = "recovery-code";

export interface AccountKeyState {
    readonly akVersion: number;
    readonly signPublicKey: Uint8Array;
    readonly hpkePublicKey: Uint8Array;
    readonly passkeyLocks: ReadonlyArray<{ lockId: string; akVersion: number; envelope: Uint8Array }>;
    readonly hasPasswordLock: boolean;
    /** A recovery kit was saved for the account's current key version. */
    readonly hasRecoveryCode: boolean;
}

export async function accountKeyState(userId: string): Promise<AccountKeyState | null> {
    const [key, locks] = await Promise.all([
        prisma.chatAccountKey.findUnique({
            where: { userId },
            select: { akVersion: true, signPublicKey: true, hpkePublicKey: true }
        }),
        prisma.chatAccountKeyLock.findMany({
            where: { userId },
            select: { kind: true, lockId: true, akVersion: true, envelope: true },
            orderBy: { createdAt: "asc" },
            take: 64
        })
    ]);
    if (!key) return null;
    return {
        akVersion: key.akVersion,
        signPublicKey: key.signPublicKey,
        hpkePublicKey: key.hpkePublicKey,
        passkeyLocks: locks
            .filter((lock) => lock.kind === "passkey-prf")
            .map((lock) => ({ lockId: lock.lockId, akVersion: lock.akVersion, envelope: lock.envelope })),
        hasPasswordLock: locks.some((lock) => lock.kind === "password"),
        hasRecoveryCode: locks.some((lock) => lock.kind === "recovery-code" && lock.akVersion === key.akVersion)
    };
}

/** Publish an account's first key. Refused when it already has one: replacing
 *  it is a rotation, which needs every lock re-sealed and is a later phase. */
export async function createAccountKey(
    userId: string,
    input: { akVersion: number; signPublicKey: Uint8Array; hpkePublicKey: Uint8Array }
): Promise<boolean> {
    try {
        await prisma.chatAccountKey.create({
            data: {
                userId,
                akVersion: input.akVersion,
                signPublicKey: Buffer.from(input.signPublicKey),
                hpkePublicKey: Buffer.from(input.hpkePublicKey)
            }
        });
        // Into the key log at once; a failure here is repaired by the first proof anybody asks for.
        await keyLog.appendEntry({ userId, ...input }).catch((caught: unknown) => {
            console.error("polaris: an account key could not be appended to the key log:", caught);
        });
        return true;
    } catch (caught) {
        if (caught instanceof Prisma.PrismaClientKnownRequestError && caught.code === "P2002") return false;
        throw caught;
    }
}

/** Store or replace one lock's envelope, for the account's current key version. */
export async function putLock(
    userId: string,
    lock: { kind: "password" | "passkey-prf" | "recovery-code"; lockId: string; akVersion: number; envelope: Uint8Array }
): Promise<boolean> {
    const key = await prisma.chatAccountKey.findUnique({ where: { userId }, select: { akVersion: true } });
    if (!key || key.akVersion !== lock.akVersion) return false;
    const envelope = Buffer.from(lock.envelope);
    await prisma.chatAccountKeyLock.upsert({
        where: { userId_kind_lockId: { userId, kind: lock.kind, lockId: lock.lockId } },
        create: { userId, kind: lock.kind, lockId: lock.lockId, akVersion: lock.akVersion, envelope },
        update: { akVersion: lock.akVersion, envelope }
    });
    return true;
}

export async function deletePasskeyLock(userId: string, lockId: string): Promise<void> {
    await prisma.chatAccountKeyLock.deleteMany({ where: { userId, kind: "passkey-prf", lockId } });
}

/** The password envelope, for the caller of a successful OPAQUE finish only. */
export async function passwordEnvelope(
    userId: string
): Promise<{ akVersion: number; envelope: Uint8Array } | null> {
    const row = await prisma.chatAccountKeyLock.findUnique({
        where: { userId_kind_lockId: { userId, kind: "password", lockId: PASSWORD_LOCK_ID } },
        select: { akVersion: true, envelope: true }
    });
    return row ? { akVersion: row.akVersion, envelope: row.envelope } : null;
}

/**
 * The recovery-code envelope, for the signed-in account itself. Handing it to
 * that session is safe: it opens only with a 160-bit code nobody but its owner
 * holds (chat-crypto `recovery-code`), so there is nothing to guess against.
 */
export async function recoveryCodeEnvelope(userId: string): Promise<{ akVersion: number; envelope: Uint8Array } | null> {
    const row = await prisma.chatAccountKeyLock.findUnique({
        where: { userId_kind_lockId: { userId, kind: "recovery-code", lockId: RECOVERY_CODE_LOCK_ID } },
        select: { akVersion: true, envelope: true }
    });
    return row ? { akVersion: row.akVersion, envelope: row.envelope } : null;
}
