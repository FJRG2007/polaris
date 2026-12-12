/**
 * What the server keeps about an account's encrypted Drive: the Drive key's
 * public halves and envelopes (none of which it can open), the account's own
 * switch, the migration ledger and the agents' grants. Every read and write is
 * scoped to the signed-in account by the caller (`handler.ts`).
 *
 * Server-only.
 */

import * as policy from "./policy";
import { prisma } from "@polaris/db";
import { loadEnv } from "@polaris/config";
import * as driveKeys from "@polaris/chat-crypto/drive-keys";
import { sealedChatServed } from "@/lib/chat/e2ee/flag";
import { decryptSecret, encryptSecret } from "@polaris/storage";
import { RECOVERY_CODE_LOCK_ID } from "@/lib/chat/e2ee/account-keys";

/** How long the answer to "is anything sealed in Drive here" is kept: it is asked on every request while the feature is off. */
const SEALED_TTL_MS = 30_000;
const SEALED_KEPT = Symbol.for("polaris.drive.e2ee.sealed");
const sealedHolder = globalThis as { [SEALED_KEPT]?: { at: number; sealed: boolean } };

/**
 * Whether anything on this instance is end-to-end encrypted in Drive: a
 * sealed node, or an account whose switch is on. Once true it stays true for
 * the life of the process; a read that fails keeps the last answer, and with
 * none says no for this one call only (nothing is kept, so the next call asks
 * again).
 */
async function driveSealedAnywhere(): Promise<boolean> {
    const kept = sealedHolder[SEALED_KEPT];
    if (kept && (kept.sealed || Date.now() - kept.at < SEALED_TTL_MS)) return kept.sealed;
    try {
        const [node, account] = await Promise.all([
            prisma.driveE2eeNode.findFirst({ select: { id: true } }),
            prisma.driveE2eeAccount.findFirst({ where: { state: { in: ["migrating", "on"] } }, select: { userId: true } })
        ]);
        const sealed = !!node || !!account;
        sealedHolder[SEALED_KEPT] = { at: Date.now(), sealed };
        return sealed;
    } catch (caught) {
        if (kept) return kept.sealed;
        console.error("drive e2ee: could not tell whether anything is sealed:", caught);
        return false;
    }
}

/** Forget the kept answer; for tests. */
export function forgetDriveSealed(): void {
    sealedHolder[SEALED_KEPT] = undefined;
}

/**
 * Whether encrypted Drive is served here, read on every call so a test can
 * switch it per case. It does not follow sealed chat's rollout: the account
 * keys it needs are served whenever it is (`accountKeysServed`), so switching
 * a chat pilot off never hides an encrypted file.
 */
export async function driveE2eeServed(): Promise<policy.DriveE2eeServed> {
    const value = process.env.POLARIS_INTERNAL_DRIVE_E2EE;
    const direct = policy.driveE2eeStateFrom(value, policy.DRIVE_E2EE_DEFAULT_ON, false);
    if (direct !== "off") return direct;
    return policy.driveE2eeStateFrom(value, policy.DRIVE_E2EE_DEFAULT_ON, await driveSealedAnywhere());
}

/**
 * Whether the account-key routes (`/api/e2ee/keys`, the key log) answer: while
 * sealed chat is served, and while encrypted Drive is, since the Drive key is
 * sealed under the account key and opened with the same locks.
 */
export async function accountKeysServed(): Promise<boolean> {
    return (await sealedChatServed()) || (await driveE2eeServed()) !== "off";
}

export interface DriveAccountState {
    readonly served: policy.DriveE2eeServed;
    readonly state: policy.AccountState;
    readonly padding: boolean;
    readonly hasRecoveryKit: boolean;
    /** The account key version, or null when the account has none yet. */
    readonly akVersion: number | null;
    readonly key: {
        readonly dkVersion: number;
        readonly akVersion: number;
        readonly signPublicKey: Uint8Array;
        readonly hpkePublicKey: Uint8Array;
        readonly envelope: Uint8Array;
        readonly rootEnvelope: Uint8Array;
        readonly rootSignature: Uint8Array | null;
    } | null;
    readonly items: Readonly<Record<policy.ItemState, number>>;
}

export async function accountState(userId: string): Promise<DriveAccountState> {
    const [served, account, chatKey, kit, counts] = await Promise.all([
        driveE2eeServed(),
        prisma.driveE2eeAccount.findUnique({
            where: { userId },
            select: {
                dkVersion: true,
                akVersion: true,
                signPublicKey: true,
                hpkePublicKey: true,
                envelope: true,
                rootEnvelope: true,
                rootSignature: true,
                state: true,
                padding: true
            }
        }),
        prisma.chatAccountKey.findUnique({ where: { userId }, select: { akVersion: true } }),
        prisma.chatAccountKeyLock.findFirst({ where: { userId, kind: "recovery-code", lockId: RECOVERY_CODE_LOCK_ID }, select: { akVersion: true } }),
        prisma.driveE2eeItem.groupBy({ by: ["state"], where: { userId }, _count: { _all: true } })
    ]);
    const items: Record<policy.ItemState, number> = { plain: 0, sealed: 0, verified: 0, purged: 0 };
    for (const row of counts) if (row.state in items) items[row.state as policy.ItemState] = row._count._all;
    return {
        served,
        state: policy.effectiveAccountState(policy.accountStateFrom(account?.state), items),
        padding: account?.padding ?? true,
        // A kit saved for an older key version does not open the current one.
        hasRecoveryKit: !!chatKey && kit?.akVersion === chatKey.akVersion,
        akVersion: chatKey?.akVersion ?? null,
        key: account && {
            dkVersion: account.dkVersion,
            akVersion: account.akVersion,
            signPublicKey: account.signPublicKey,
            hpkePublicKey: account.hpkePublicKey,
            envelope: account.envelope,
            rootEnvelope: account.rootEnvelope,
            rootSignature: account.rootSignature ?? null
        },
        items
    };
}

/**
 * Publish the account's first Drive key. Refused when it already has one, or
 * when the envelope is not sealed under the account key version the account
 * holds now. Always created off: publishing a key turns nothing on.
 */
export async function createDriveKey(
    userId: string,
    input: {
        dkVersion: number;
        akVersion: number;
        signPublicKey: Uint8Array;
        hpkePublicKey: Uint8Array;
        envelope: Uint8Array;
        rootEnvelope: Uint8Array;
        rootSignature?: Uint8Array;
    }
): Promise<"created" | "exists" | "stale" | "invalid"> {
    const chatKey = await prisma.chatAccountKey.findUnique({ where: { userId }, select: { akVersion: true } });
    if (!chatKey || chatKey.akVersion !== input.akVersion) return "stale";
    // The browser is what relies on this signature; checked here too so a malformed one is never stored.
    if (input.rootSignature && !(await driveKeys.verifyRootEnvelope(input.signPublicKey, input.rootSignature, { userId, dkVersion: input.dkVersion }, input.rootEnvelope)))
        return "invalid";
    const { rootSignature, ...rest } = input;
    const created = await prisma.driveE2eeAccount.createMany({
        data: [{ userId, ...rest, rootSignature: rootSignature ?? null, state: "off" }],
        skipDuplicates: true
    });
    return created.count === 1 ? "created" : "exists";
}

/**
 * Store the signature over the root envelope already there, made by a device
 * that proved that root against the account's signed tree. Only onto an
 * unsigned root of the Drive key version the device saw, and only a
 * signature the published signing key verifies.
 */
export async function signRoot(userId: string, dkVersion: number, rootSignature: Uint8Array): Promise<"signed" | "stale" | "invalid"> {
    const account = await prisma.driveE2eeAccount.findUnique({ where: { userId }, select: { dkVersion: true, signPublicKey: true, rootEnvelope: true, rootSignature: true } });
    if (!account || account.dkVersion !== dkVersion || account.rootSignature) return "stale";
    if (!(await driveKeys.verifyRootEnvelope(account.signPublicKey, rootSignature, { userId, dkVersion }, account.rootEnvelope))) return "invalid";
    const stored = await prisma.driveE2eeAccount.updateMany({ where: { userId, dkVersion, rootSignature: null }, data: { rootSignature } });
    return stored.count === 1 ? "signed" : "stale";
}

/**
 * Replace an unsigned root with a new one the device made and signed. Only
 * while the encrypted tree is empty: with nothing under the root, a new root
 * key loses nothing, and the old one is never trusted.
 */
export async function replaceRoot(userId: string, dkVersion: number, rootEnvelope: Uint8Array, rootSignature: Uint8Array): Promise<"replaced" | "stale" | "invalid"> {
    const account = await prisma.driveE2eeAccount.findUnique({ where: { userId }, select: { dkVersion: true, signPublicKey: true, rootSignature: true } });
    if (!account || account.dkVersion !== dkVersion || account.rootSignature) return "stale";
    if (!(await driveKeys.verifyRootEnvelope(account.signPublicKey, rootSignature, { userId, dkVersion }, rootEnvelope))) return "invalid";
    const stored = await prisma.driveE2eeAccount.updateMany({
        where: { userId, dkVersion, rootSignature: null, user: { driveE2eeNodes: { none: {} } } },
        data: { rootEnvelope, rootSignature }
    });
    return stored.count === 1 ? "replaced" : "stale";
}

/** Move the account's switch, but only from the state the caller saw, so two tabs cannot race each other. */
async function moveState(userId: string, from: ReadonlyArray<policy.AccountState>, to: policy.AccountState, emptyTree = false): Promise<boolean> {
    const moved = await prisma.driveE2eeAccount.updateMany({
        where: { userId, state: { in: [...from] }, ...(emptyTree ? { user: { driveE2eeNodes: { none: {} } } } : {}) },
        data: { state: to, stateAt: new Date() }
    });
    return moved.count === 1;
}

/**
 * Turn encryption on: refused without a saved recovery kit (decision 3). It
 * opens "Encrypted files"; nothing migrates the rest of the Drive yet, so the
 * switch goes straight to on rather than to a migration nothing would run.
 */
export async function turnOn(userId: string): Promise<policy.MigrationRefusal | null> {
    const state = await accountState(userId);
    const refusal = policy.migrationRefusal({ served: state.served, hasDriveKey: !!state.key, hasRecoveryKit: state.hasRecoveryKit, state: state.state });
    if (refusal) return refusal;
    return (await moveState(userId, ["off", "reverting"], "on")) ? null : "already-on";
}

/**
 * "Turn encryption off", possible only while nothing has been purged and the
 * encrypted tree is empty. With no migrated item to bring back the switch is
 * simply off; `reverting` is kept for the day a migration has items to undo.
 */
export async function turnOff(userId: string): Promise<{ refusal: policy.RevertRefusal } | { state: policy.AccountState }> {
    const [state, nodes] = await Promise.all([accountState(userId), prisma.driveE2eeNode.count({ where: { userId } })]);
    const refusal = policy.revertRefusal({ state: state.state, purged: state.items.purged, nodes });
    if (refusal) return { refusal };
    const migrated = state.items.plain + state.items.sealed + state.items.verified;
    const to: policy.AccountState = migrated > 0 ? "reverting" : "off";
    if (await moveState(userId, ["migrating", "on"], to, true)) return { state: to };
    // Refused by the empty-tree condition when a file landed after the count.
    return { refusal: (await prisma.driveE2eeNode.count({ where: { userId } })) > 0 ? "has-files" : "not-on" };
}

export async function setPadding(userId: string, padding: boolean): Promise<boolean> {
    const updated = await prisma.driveE2eeAccount.updateMany({ where: { userId }, data: { padding } });
    return updated.count === 1;
}

/** The migration items whose plain original may be purged now, oldest first, bounded. */
export async function purgeCandidates(now: Date, limit = 200): Promise<Array<{ id: string; userId: string; connectionId: string; pathHash: string }>> {
    const rows = await prisma.driveE2eeItem.findMany({
        where: { state: "verified", purgeAfter: { lte: now }, user: { driveE2eeAccount: { state: { in: ["on", "migrating"] } } } },
        select: { id: true, userId: true, connectionId: true, pathHash: true },
        orderBy: { purgeAfter: "asc" },
        take: limit
    });
    return rows;
}

/** Record a ledger item's next state, refused when the move is not one the migration makes. */
export async function moveItem(id: string, from: policy.ItemState, to: policy.ItemState, now: Date): Promise<boolean> {
    if (!policy.itemTransitionAllowed(from, to)) return false;
    const stamp =
        to === "sealed" ? { sealedAt: now } : to === "verified" ? { verifiedAt: now, purgeAfter: policy.purgeAfterFrom(now) } : to === "purged" ? { purgedAt: now } : { sealedAt: null, verifiedAt: null, purgeAfter: null };
    const moved = await prisma.driveE2eeItem.updateMany({ where: { id, state: from }, data: { state: to, ...stamp } });
    return moved.count === 1;
}

export interface PendingGrant {
    readonly id: string;
    readonly nodeId: string;
    readonly agent: string;
    readonly requestedFrom: string;
    readonly publicKey: Uint8Array;
    readonly ttlSeconds: number;
    readonly expiresAt: Date;
}

/**
 * A server-run agent asks to read one encrypted item. The grant gets its own
 * X-Wing pair: the public half goes to the approving device, which seals the
 * item's key to it; the private half is kept under the master key until the
 * grant ends.
 */
export async function requestGrant(
    userId: string,
    input: { nodeId: string; agent: "polar" | "mcp"; requestedFrom: string; ttlSeconds?: number },
    now: Date = new Date()
): Promise<{ id: string } | "unavailable" | "too-many"> {
    if ((await driveE2eeServed()) !== "on") return "unavailable";
    const pending = await prisma.driveE2eeGrant.count({ where: { userId, status: "pending", expiresAt: { gt: now } } });
    if (pending >= policy.GRANT_PENDING_MAX) return "too-many";
    const pair = await driveKeys.generateGrantKeyPair();
    const publicKey = pair.publicKey;
    const privateBytes = Buffer.from(pair.privateKey);
    pair.privateKey.fill(0);
    const sealed = encryptSecret(privateBytes.toString("base64"), loadEnv().POLARIS_MASTER_KEY);
    privateBytes.fill(0);
    const ttl = Math.min(policy.GRANT_MAX_SECONDS, Math.max(policy.GRANT_MIN_SECONDS, input.ttlSeconds ?? policy.GRANT_DEFAULT_SECONDS));
    const grant = await prisma.driveE2eeGrant.create({
        data: {
            userId,
            nodeId: input.nodeId,
            agent: input.agent,
            requestedFrom: input.requestedFrom,
            publicKey,
            privateKey: new Uint8Array(sealed.ciphertext),
            privateNonce: new Uint8Array(sealed.nonce),
            privateKeyId: sealed.keyId,
            ttlSeconds: ttl,
            expiresAt: new Date(now.getTime() + policy.GRANT_REQUEST_SECONDS * 1000)
        },
        select: { id: true }
    });
    return grant;
}

export async function pendingGrants(userId: string, now: Date = new Date()): Promise<PendingGrant[]> {
    return prisma.driveE2eeGrant.findMany({
        where: { userId, status: "pending", expiresAt: { gt: now } },
        select: { id: true, nodeId: true, agent: true, requestedFrom: true, publicKey: true, ttlSeconds: true, expiresAt: true },
        orderBy: { createdAt: "desc" },
        take: policy.GRANT_PENDING_MAX
    });
}

/** Approve from another of the owner's devices, with the item's key sealed to the grant by that device. */
export async function approveGrant(
    approver: { userId: string; deviceId: string },
    grantId: string,
    sealedKey: Uint8Array,
    now: Date = new Date()
): Promise<policy.GrantRefusal | "not-found" | null> {
    const grant = await prisma.driveE2eeGrant.findUnique({
        where: { id: grantId },
        select: { userId: true, status: true, requestedFrom: true, expiresAt: true, ttlSeconds: true }
    });
    // Somebody else's grant answers exactly as a missing one does.
    if (!grant || grant.userId !== approver.userId) return "not-found";
    const refusal = policy.grantRefusal(grant, approver, now);
    if (refusal) return refusal;
    const moved = await prisma.driveE2eeGrant.updateMany({
        where: { id: grantId, userId: approver.userId, status: "pending" },
        data: { status: "approved", approvedFrom: approver.deviceId, sealedKey, decidedAt: now, expiresAt: new Date(now.getTime() + grant.ttlSeconds * 1000) }
    });
    return moved.count === 1 ? null : "not-pending";
}

/** Refuse a pending request or end an approved grant early; either way its keys are destroyed. */
export async function endGrant(userId: string, grantId: string, status: "refused" | "revoked", now: Date = new Date()): Promise<boolean> {
    const ended = await prisma.driveE2eeGrant.updateMany({
        where: { id: grantId, userId, status: status === "refused" ? "pending" : { in: ["pending", "approved"] } },
        data: { status, decidedAt: now, privateKey: null, privateNonce: null, privateKeyId: null, sealedKey: null }
    });
    return ended.count === 1;
}

/** Destroy the keys of every grant that has run out. Idempotent; run by the sweep. */
export async function expireGrants(now: Date = new Date()): Promise<number> {
    const ended = await prisma.driveE2eeGrant.updateMany({
        where: { status: { in: ["pending", "approved"] }, expiresAt: { lte: now } },
        data: { status: "expired", privateKey: null, privateNonce: null, privateKeyId: null, sealedKey: null }
    });
    return ended.count;
}

/**
 * The agent's way in: the grant's private key and the sealed item key, only
 * while the grant is active for that very item. The caller opens the sealed
 * key with `openHybrid` and forgets both when its one read is done.
 */
export async function activeGrantKeys(
    userId: string,
    grantId: string,
    nodeId: string,
    now: Date = new Date()
): Promise<{ privateKey: Uint8Array; sealedKey: Uint8Array } | null> {
    const grant = await prisma.driveE2eeGrant.findUnique({
        where: { id: grantId },
        select: { userId: true, nodeId: true, status: true, expiresAt: true, sealedKey: true, privateKey: true, privateNonce: true, privateKeyId: true }
    });
    if (!grant || grant.userId !== userId || grant.nodeId !== nodeId || !policy.grantActive(grant, now)) return null;
    if (!grant.privateKey || !grant.privateNonce || !grant.privateKeyId || !grant.sealedKey) return null;
    const opened = decryptSecret({ ciphertext: Buffer.from(grant.privateKey), nonce: Buffer.from(grant.privateNonce), keyId: grant.privateKeyId }, loadEnv().POLARIS_MASTER_KEY);
    return { privateKey: new Uint8Array(Buffer.from(opened, "base64")), sealedKey: grant.sealedKey };
}
