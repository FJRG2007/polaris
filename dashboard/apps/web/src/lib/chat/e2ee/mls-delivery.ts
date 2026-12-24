/**
 * The MLS delivery service for chat (docs/chat-e2ee-mls.md; RFC 9750's DS
 * role): it stores and routes bytes it cannot read. Devices, their one-use key
 * packages, one group per conversation, an ordered log per group and the
 * history-key envelopes. Everything cryptographic happens on the devices (and,
 * for the members the server runs, in `mls-store.ts`).
 *
 * Ordering is the one thing the server decides: a commit is accepted only for
 * the epoch the group is at, as one compare-and-set, so two devices committing
 * at once never fork the group - the loser is told the epoch moved, processes
 * the winner's commit and tries again. Recovery for a device that lost its
 * state is the latest GroupInfo, kept here for an external commit.
 *
 * Callers authorize first (the route checks the session and that the account
 * reaches the conversation); this module only enforces bounds.
 */

import { prisma } from "@polaris/db";
import { publishChatChange } from "@/lib/chat/live";
import { getSetting } from "@/lib/setting-store";
import { SERVICE_ACCOUNT_IDS } from "@/lib/chat/service-ids";
import { SWEEP_EPOCH_FLOOR } from "./mls-history-keys";
import { historyFloorsOf, readsFrom } from "@/lib/chat/history-rule";

export const MAX_KEY_PACKAGES_PER_DEVICE = 100;
export const MAX_CLAIM_USERS = 100;
export const MAX_EVENTS_PER_READ = 200;
export const MAX_WELCOMES_PER_COMMIT = 100;
/**
 * How many epochs a large group's tree is kept for (`MlsTreePart`): a Welcome
 * needs the tree of the epoch it was made in, so one that waits while the
 * group moves this many epochs on is past it and its device joins by external
 * commit from the latest tree instead. At ~2.6 MB of tree per thousand
 * members, this bounds what one group holds.
 */
export const TREE_EPOCHS = 4n;
/** Key-package rows `accountsWithKeyPackages` reads at most. */
const MAX_KEY_PACKAGE_ROWS = 2_000;
/**
 * How much of a group's log is kept: the last 256 epochs. A device further
 * behind than that cannot catch up commit by commit anyway once one is gone,
 * and rejoins from the latest GroupInfo by an external commit, which is what
 * the group keeps it for. Pruned every 32 epochs, inside the commit's own
 * transaction, so the log of a busy group stays bounded with no job to run.
 */
export const RETAINED_EPOCHS = 256n;
const PRUNE_EVERY_EPOCHS = 32n;

/** What a request said it was, as a session records it: user-agent, brands, platform. */
export interface DeviceClient {
    readonly userAgent?: string;
    readonly userAgentBrands?: string;
    readonly userAgentPlatform?: string;
}

/** The longest user-agent kept: a header is as long as its sender wants, a real one is well under this. */
const MAX_USER_AGENT = 512;

/** The three columns of a reading, all written together so a newer one never mixes with an older one. */
const clientColumns = (client: DeviceClient) => ({
    userAgent: client.userAgent?.slice(0, MAX_USER_AGENT) ?? null,
    userAgentBrands: client.userAgentBrands ?? null,
    userAgentPlatform: client.userAgentPlatform ?? null
});

/** A device across accounts: `${userId}/${device}`. */
export const deviceAddress = (userId: string, device: string) => `${userId}/${device}`;

export class MlsDeliveryRefusal extends Error {
    constructor(
        readonly reason:
            | "unknownDevice"
            | "tooManyKeyPackages"
            | "unknownGroup"
            | "groupExists"
            | "staleEpoch"
            | "treeMissing"
            | "malformedCommit"
            | "historyKeyRefused"
    ) {
        super(reason);
        this.name = "MlsDeliveryRefusal";
    }
}

/**
 * Record (or refresh) a device and the protocol version it declares.
 *
 * A new device raises no notice here: the session that registers it signed in,
 * and that sign-in alert is the one notice the account gets about it
 * (BUG-0318). `holdsAccountKey` is the device's own word on whether it has the
 * account's chat key (BUG-0232), what `signOutRisk` counts; a caller that says
 * nothing leaves what was recorded, and a new device without it holds none.
 * `client` is what the request said it was, kept so the account's device list
 * can name the device after its session ends (`sealed-device-names.ts`); left as
 * it was when absent.
 */
export async function registerDevice(
    userId: string,
    device: string,
    signatureKey: Uint8Array,
    e2eeVersion: number,
    holdsAccountKey?: boolean,
    sessionId?: string,
    client?: DeviceClient
): Promise<void> {
    const now = new Date();
    // The session that registers it binds it: once that session ends, the device is retired (`retiredDevices`).
    const bound = {
        ...(holdsAccountKey === undefined ? {} : { holdsAccountKey }),
        ...(sessionId ? { sessionId } : {}),
        ...(client?.userAgent ? clientColumns(client) : {})
    };
    await prisma.mlsDevice.upsert({
        where: { userId_device: { userId, device } },
        create: {
            userId,
            device,
            signatureKey: Buffer.from(signatureKey),
            e2eeVersion,
            lastSeenAt: now,
            ...bound
        },
        update: { signatureKey: Buffer.from(signatureKey), e2eeVersion, lastSeenAt: now, ...bound }
    });
    // No notice of its own: the session's sign-in alert already told the account of
    // this device, and a second one - or that one rewritten - is noise (BUG-0318).
}

/**
 * Days a device may go unseen before it counts as retired (decision 7 of
 * docs/chat-e2ee-proposal.md: 30 by default, 7 to 90): its leaves leave each
 * group at the next member's send and it is handed out to nobody new. It comes
 * back on its own the next time it opens - it registers again and rejoins each
 * conversation by an external commit, reading the past from its account's
 * history keys. WhatsApp logs a linked device out after 30 days unused, Signal
 * after 30 (the proposal cites 45); Matrix keeps devices until signed out.
 */
export const INACTIVE_DEVICE_DAYS = { fallback: 30, min: 7, max: 90 } as const;
export const INACTIVE_DEVICE_DAYS_SETTING = "chat.e2ee.inactiveDeviceDays";

/** The instance's limit, from `Setting` when an administrator set one, clamped to 7-90. */
export async function inactiveDeviceDays(): Promise<number> {
    return inactiveDaysFrom(await getSetting(INACTIVE_DEVICE_DAYS_SETTING).catch(() => null));
}

/** The limit a stored `Setting` value means: the default when unset or unreadable, else clamped to 7-90. */
export function inactiveDaysFrom(stored: string | null | undefined): number {
    const days = Number.parseInt(stored ?? "", 10);
    if (!Number.isFinite(days)) return INACTIVE_DEVICE_DAYS.fallback;
    return Math.min(INACTIVE_DEVICE_DAYS.max, Math.max(INACTIVE_DEVICE_DAYS.min, days));
}

/**
 * An account's limit: the instance's, or a tighter one any organization it
 * belongs to set (as owner or member). An organization may only shorten it - a
 * value at or above the instance's changes nothing - so the strictest applies.
 */
export function strictestDays(
    instance: number,
    orgDays: readonly (number | null | undefined)[]
): number {
    const tighter = orgDays
        .filter((days): days is number => typeof days === "number" && Number.isFinite(days))
        .map((days) => inactiveDaysFrom(String(days)));
    return Math.min(instance, ...tighter);
}

/**
 * Each account's cutoff: the moment before which a device of it last seen
 * counts as retired. Two indexed reads whatever the number of accounts: their
 * memberships, then the organizations among those (or owned by them) that set a
 * limit.
 */
export async function inactiveCutoffs(
    userIds: readonly string[],
    now = Date.now()
): Promise<Map<string, Date>> {
    const users = [...new Set(userIds)];
    const instance = await inactiveDeviceDays();
    const cutoffs = new Map(users.map((userId) => [userId, new Date(now - instance * 86_400_000)]));
    if (!users.length) return cutoffs;
    const memberships = await prisma.organizationMember.findMany({
        where: { userId: { in: users } },
        select: { userId: true, orgId: true }
    });
    const limited = await prisma.organization.findMany({
        where: {
            sealedDeviceDays: { not: null },
            OR: [
                { id: { in: [...new Set(memberships.map((m) => m.orgId))] } },
                { ownerId: { in: users } }
            ]
        },
        select: { id: true, ownerId: true, sealedDeviceDays: true }
    });
    if (!limited.length) return cutoffs;
    const days = new Map(limited.map((org) => [org.id, org.sealedDeviceDays]));
    for (const userId of users) {
        const own = [
            ...memberships.filter((m) => m.userId === userId).map((m) => days.get(m.orgId)),
            ...limited.filter((org) => org.ownerId === userId).map((org) => org.sealedDeviceDays)
        ];
        cutoffs.set(userId, new Date(now - strictestDays(instance, own) * 86_400_000));
    }
    return cutoffs;
}

/** A device's `lastSeenAt` moves at most this often from its ordinary traffic. */
const SEEN_EVERY_MS = 60 * 60_000;

/**
 * Note that the device is in use (any op it makes): one write an hour at most,
 * so a tab open for weeks never counts as inactive. False when the device is
 * unknown - never registered, or retired since.
 */
export async function touchDevice(
    userId: string,
    device: string,
    now = new Date()
): Promise<boolean> {
    const row = await prisma.mlsDevice.findUnique({
        where: { userId_device: { userId, device } },
        select: { lastSeenAt: true }
    });
    if (!row) return false;
    if (now.getTime() - row.lastSeenAt.getTime() >= SEEN_EVERY_MS)
        await prisma.mlsDevice.updateMany({ where: { userId, device }, data: { lastSeenAt: now } });
    return true;
}

/**
 * Retire a device: the browser signed its account out. Its record and every
 * key package go, so nobody adds it again, and every group drops its leaf at
 * the next member's send (`retiredDevices`). Idempotent.
 */
export async function retireDevice(userId: string, device: string): Promise<void> {
    await prisma.$transaction(async (tx) => {
        await tx.mlsKeyPackage.deleteMany({ where: { userId, device } });
        await tx.mlsDevice.deleteMany({ where: { userId, device } });
    });
    announceDeviceRemoval(userId);
}

/**
 * Tell the account's open screens that one of its devices is gone (removed, signed
 * out, or its session ended): each of them still holding the groups takes the
 * device's leaves out now, which moves every sealed conversation to a new epoch
 * without anybody doing anything. A frame with no content; whoever is offline
 * does it the next time a member sends (`retiredDevices`) or opens.
 */
export function announceDeviceRemoval(userId: string): void {
    publishChatChange({ kind: "devices", actorId: userId, audience: [userId] });
}

/**
 * How long a device that asked what signing out would cost is not counted as
 * keeping the history: long enough to read the question and answer it. A device
 * that stays after all only makes the others ask until this passes.
 */
export const LEAVING_MS = 30 * 60_000;

/**
 * What signing `device` out of `userId`'s account would leave behind: how many of
 * the account's other devices keep the history (registered holding the account
 * key, session open, seen within the inactivity limit, and not about to leave
 * themselves - `docs/chat-e2ee-mls.md`, "New devices of an account") and whether
 * the account is in any sealed conversation at all (`sealedGroups`: it has a
 * group, or its history was cut over to sealed with no group made yet; true when
 * the first page of memberships has neither but more follow, since that is not
 * known).
 *
 * `leaving` marks the asking device in the same locked step that counts the
 * others, so of two devices asking at once the second sees the first one gone.
 */
export async function signOutRisk(
    userId: string,
    device: string,
    leaving = false,
    now = Date.now()
): Promise<{ otherDevices: number; sealedGroups: boolean }> {
    const cutoffs = await inactiveCutoffs([userId], now);
    const [rows, groups] = await Promise.all([
        prisma.$transaction(async (tx) => {
            if (leaving) {
                await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`mls-sign-out:${userId}`}))`;
                await tx.mlsDevice.updateMany({
                    where: { userId, device },
                    data: { leavingAt: new Date(now) }
                });
            }
            return tx.mlsDevice.findMany({
                where: {
                    userId,
                    device: { not: device },
                    holdsAccountKey: true,
                    lastSeenAt: { gte: cutoffs.get(userId)! },
                    OR: [{ leavingAt: null }, { leavingAt: { lt: new Date(now - LEAVING_MS) } }]
                },
                select: { sessionId: true },
                orderBy: { lastSeenAt: "desc" },
                take: 100
            });
        }),
        memberGroups(userId)
    ]);
    const signedIn = await liveSessions(rows, now);
    return {
        otherDevices: rows.filter(signedIn).length,
        sealedGroups:
            groups.channelIds.length > 0 || groups.next !== null || (await cutOver(userId))
    };
}

/**
 * Whether a conversation of the account's was moved to sealed history without a
 * group yet (`legacy-migration.ts`: the group comes with the next send). Asked
 * only when all of the account's memberships fit one page and none has a group.
 */
async function cutOver(userId: string): Promise<boolean> {
    const rows = await prisma.chatChannelMember.findMany({
        where: { userId },
        orderBy: { channelId: "asc" },
        take: MEMBER_GROUPS_PAGE,
        select: { channelId: true }
    });
    if (!rows.length) return false;
    const cut = await prisma.chatMigration.count({
        where: { channelId: { in: rows.map((row) => row.channelId) }, state: "cut" },
        take: 1
    });
    return cut > 0;
}

/** Conversations read from the caller's memberships per `memberGroups` page. */
export const MEMBER_GROUPS_PAGE = 500;

/**
 * One page of the sealed conversations an account is in: those among its next
 * `MEMBER_GROUPS_PAGE` memberships (id order after `after`) that have an MLS
 * group. `next` is where to ask for the following page, null at the end. Two
 * indexed reads whatever the number of conversations.
 */
export async function memberGroups(
    userId: string,
    after?: string
): Promise<{ channelIds: string[]; next: string | null }> {
    const rows = await prisma.chatChannelMember.findMany({
        where: { userId, ...(after ? { channelId: { gt: after } } : {}) },
        orderBy: { channelId: "asc" },
        take: MEMBER_GROUPS_PAGE,
        select: { channelId: true }
    });
    if (!rows.length) return { channelIds: [], next: null };
    const groups = await prisma.mlsGroup.findMany({
        where: { channelId: { in: rows.map((row) => row.channelId) } },
        select: { channelId: true }
    });
    const next = rows.length === MEMBER_GROUPS_PAGE ? rows[rows.length - 1]!.channelId : null;
    return { channelIds: groups.map((group) => group.channelId), next };
}

/**
 * Of these device addresses (leaves of a group), the ones no longer in use:
 * retired, never known, or unseen since its account's cutoff (`inactiveCutoffs`).
 * A member the server runs (Polar, a webhook) is never one: its device lives on
 * the server and registers each time it acts, so a quiet month says nothing
 * about a lost device.
 */
export async function retiredDevices(
    addresses: readonly string[],
    now = Date.now()
): Promise<string[]> {
    const services = new Set(SERVICE_ACCOUNT_IDS);
    const wanted = [...new Set(addresses)].filter(
        (address) => !services.has(address.slice(0, address.indexOf("/")))
    );
    if (!wanted.length) return [];
    const parsed = wanted.map((address) => ({
        address,
        userId: address.slice(0, address.indexOf("/")),
        device: address.slice(address.indexOf("/") + 1)
    }));
    const rows = await prisma.mlsDevice.findMany({
        where: {
            userId: { in: [...new Set(parsed.map((p) => p.userId))] },
            device: { in: parsed.map((p) => p.device) }
        },
        select: { userId: true, device: true, lastSeenAt: true, sessionId: true }
    });
    const cutoffs = await inactiveCutoffs(
        parsed.map((p) => p.userId),
        now
    );
    const signedIn = await liveSessions(rows, now);
    const live = new Set(
        rows
            .filter((r) => r.lastSeenAt >= cutoffs.get(r.userId)! && signedIn(r))
            .map((r) => deviceAddress(r.userId, r.device))
    );
    return parsed.filter((p) => !live.has(p.address)).map((p) => p.address);
}

/**
 * Whether each device's session still stands: a device bound to a session that
 * was signed out, ended from another device or by an administrator, or expired
 * is retired at once (docs/chat-e2ee-mls.md, "New devices of an account"). A
 * device registered before sessions were recorded is judged by inactivity
 * alone. One indexed read for any number of devices.
 */
async function liveSessions(
    rows: readonly { sessionId: string | null }[],
    now: number
): Promise<(row: { sessionId: string | null }) => boolean> {
    const ids = [
        ...new Set(rows.map((row) => row.sessionId).filter((id): id is string => Boolean(id)))
    ];
    if (!ids.length) return () => true;
    const open = new Set(
        (
            await prisma.session.findMany({
                where: { id: { in: ids }, expiresAt: { gt: new Date(now) } },
                select: { id: true }
            })
        ).map((row) => row.id)
    );
    return (row) => !row.sessionId || open.has(row.sessionId);
}

/** How many one-use key packages of this device are still unclaimed, so it tops them up only when low. */
export async function heldKeyPackages(
    userId: string,
    device: string,
    ciphersuite: number
): Promise<number> {
    return prisma.mlsKeyPackage.count({
        where: { userId, device, ciphersuite, lastResort: false }
    });
}

/** Publish one-use key packages, or replace the device's last-resort one. */
export async function publishKeyPackages(
    userId: string,
    device: string,
    ciphersuite: number,
    packages: readonly Uint8Array[],
    lastResort: boolean
): Promise<void> {
    await prisma.$transaction(async (tx) => {
        const known = await tx.mlsDevice.findUnique({
            where: { userId_device: { userId, device } },
            select: { userId: true }
        });
        if (!known) throw new MlsDeliveryRefusal("unknownDevice");
        if (lastResort)
            await tx.mlsKeyPackage.deleteMany({
                where: { userId, device, ciphersuite, lastResort: true }
            });
        else {
            const held = await tx.mlsKeyPackage.count({
                where: { userId, device, lastResort: false }
            });
            if (held + packages.length > MAX_KEY_PACKAGES_PER_DEVICE)
                throw new MlsDeliveryRefusal("tooManyKeyPackages");
        }
        await tx.mlsKeyPackage.createMany({
            data: packages.map((keyPackage) => ({
                userId,
                device,
                ciphersuite,
                keyPackage: Buffer.from(keyPackage),
                lastResort
            }))
        });
    });
}

/**
 * One key package for every device of each account, to add them to a group.
 * A one-use package is deleted as it is handed out (only one claimer can
 * delete a row, so a package is never given twice); a device with none left
 * answers with its last-resort package.
 */
export async function claimKeyPackages(
    userIds: readonly string[],
    ciphersuite: number
): Promise<{ address: string; keyPackage: Uint8Array }[]> {
    const users = [...new Set(userIds)].slice(0, MAX_CLAIM_USERS);
    const cutoffs = await inactiveCutoffs(users);
    const known = await prisma.mlsDevice.findMany({
        where: { userId: { in: users } },
        select: { userId: true, device: true, lastSeenAt: true, sessionId: true }
    });
    // A device unseen past its account's limit, or whose session ended, is added to nothing new,
    // and its packages go (it publishes fresh ones when it is back).
    const signedIn = await liveSessions(known, Date.now());
    const fresh = (d: { userId: string; lastSeenAt: Date; sessionId: string | null }) =>
        d.lastSeenAt >= cutoffs.get(d.userId)! && signedIn(d);
    const stale = known.filter((d) => !fresh(d));
    for (const { userId, device } of stale)
        await prisma.mlsKeyPackage.deleteMany({ where: { userId, device } });
    const devices = known.filter(fresh);
    const out: { address: string; keyPackage: Uint8Array }[] = [];
    for (const { userId, device } of devices) {
        for (let attempt = 0; attempt < 3; attempt++) {
            const row = await prisma.mlsKeyPackage.findFirst({
                where: { userId, device, ciphersuite, lastResort: false },
                orderBy: { createdAt: "asc" },
                select: { id: true, keyPackage: true }
            });
            if (!row) {
                const fallback = await prisma.mlsKeyPackage.findFirst({
                    where: { userId, device, ciphersuite, lastResort: true },
                    select: { keyPackage: true }
                });
                if (fallback)
                    out.push({
                        address: deviceAddress(userId, device),
                        keyPackage: new Uint8Array(fallback.keyPackage)
                    });
                break;
            }
            const taken = await prisma.mlsKeyPackage.deleteMany({ where: { id: row.id } });
            if (taken.count === 1) {
                out.push({
                    address: deviceAddress(userId, device),
                    keyPackage: new Uint8Array(row.keyPackage)
                });
                break;
            }
        }
    }
    return out;
}

/** The conversation's group, made by the first device that sets it up. */
export async function createGroup(
    channelId: string,
    groupId: Uint8Array,
    ciphersuite: number,
    groupInfo: Uint8Array
): Promise<void> {
    const existing = await prisma.mlsGroup.findUnique({
        where: { channelId },
        select: { channelId: true }
    });
    if (existing) throw new MlsDeliveryRefusal("groupExists");
    try {
        await prisma.mlsGroup.create({
            data: {
                channelId,
                groupId: Buffer.from(groupId),
                ciphersuite,
                epoch: 0n,
                groupInfo: Buffer.from(groupInfo)
            }
        });
    } catch {
        // The unique key lost a race with another device's create.
        throw new MlsDeliveryRefusal("groupExists");
    }
}

export async function groupState(channelId: string) {
    return prisma.mlsGroup.findUnique({
        where: { channelId },
        select: { groupId: true, ciphersuite: true, epoch: true, groupInfo: true }
    });
}

/** The group's current epoch; null while the conversation has no group. */
export async function groupEpoch(channelId: string): Promise<bigint | null> {
    const row = await prisma.mlsGroup.findUnique({ where: { channelId }, select: { epoch: true } });
    return row?.epoch ?? null;
}

/** How many parts the tree of the group's current epoch is kept in; null while it rides inside the GroupInfo. */
export async function currentTreeParts(channelId: string, epoch: bigint): Promise<number | null> {
    const row = await prisma.mlsTreePart.findFirst({
        where: { channelId, epoch, part: 0, committed: true },
        select: { parts: true }
    });
    return row?.parts ?? null;
}

/** A reader over TLS-encoded MLS bytes (RFC 9420 section 2.1): fixed-width integers and variable-length vectors. */
class MlsReader {
    private at = 0;
    constructor(private readonly bytes: Uint8Array) {}

    get done(): boolean {
        return this.at === this.bytes.length;
    }

    uint(width: 2 | 4 | 8): bigint {
        if (this.at + width > this.bytes.length) throw new RangeError("truncated");
        let value = 0n;
        for (let index = 0; index < width; index++)
            value = (value << 8n) | BigInt(this.bytes[this.at + index]!);
        this.at += width;
        return value;
    }

    /** A vector's bytes, after its variable-length size (1, 2 or 4 bytes; the top two bits say which). */
    vector(): Uint8Array {
        const first = this.bytes[this.at];
        if (first === undefined) throw new RangeError("truncated");
        const width = [1, 2, 4][first >> 6];
        if (width === undefined || this.at + width > this.bytes.length)
            throw new RangeError("malformed length");
        let length = first & 0x3f;
        for (let index = 1; index < width; index++)
            length = length * 256 + this.bytes[this.at + index]!;
        this.at += width;
        if (this.at + length > this.bytes.length) throw new RangeError("truncated");
        const out = this.bytes.subarray(this.at, this.at + length);
        this.at += length;
        return out;
    }
}

const MLS_10 = 1n;
const WIRE_PUBLIC = 1n;
const WIRE_PRIVATE = 2n;
const WIRE_GROUP_INFO = 4n;

const sameGroupId = (a: Uint8Array, b: Uint8Array) =>
    a.length === b.length && a.every((byte, index) => byte === b[index]);

/**
 * The group id and epoch a handshake message names (an `MLSMessage` holding a
 * PublicMessage or a PrivateMessage, which both begin with them); null for
 * bytes that are not one.
 */
export function handshakeHeader(bytes: Uint8Array): { groupId: Uint8Array; epoch: bigint } | null {
    try {
        const reader = new MlsReader(bytes);
        if (reader.uint(2) !== MLS_10) return null;
        const wire = reader.uint(2);
        if (wire !== WIRE_PUBLIC && wire !== WIRE_PRIVATE) return null;
        return { groupId: reader.vector(), epoch: reader.uint(8) };
    } catch {
        return null;
    }
}

/**
 * The group context a GroupInfo names (an `MLSMessage` holding one), read to
 * its last byte: protocol version, cipher suite, group id and epoch, then the
 * rest of the structure - tree hash, transcript hash, both extension lists,
 * confirmation tag, signer and signature - each where it belongs and nothing
 * after it. Null for bytes that are not one. The structure only: its signature
 * is checked by the devices that join from it.
 */
export function groupInfoHeader(
    bytes: Uint8Array
): { ciphersuite: number; groupId: Uint8Array; epoch: bigint } | null {
    try {
        const reader = new MlsReader(bytes);
        if (reader.uint(2) !== MLS_10 || reader.uint(2) !== WIRE_GROUP_INFO) return null;
        if (reader.uint(2) !== MLS_10) return null;
        const ciphersuite = Number(reader.uint(2));
        const groupId = reader.vector();
        const epoch = reader.uint(8);
        reader.vector(); // tree hash
        reader.vector(); // confirmed transcript hash
        reader.vector(); // group context extensions
        reader.vector(); // GroupInfo extensions
        reader.vector(); // confirmation tag
        reader.uint(4); // signer
        if (!reader.vector().length || !reader.done) return null; // signature, and nothing after it
        return { ciphersuite, groupId, epoch };
    } catch {
        return null;
    }
}

/**
 * Whether a commit and its GroupInfo fit the group they are sent to: the
 * commit names this group and the epoch it is made in, and the GroupInfo is
 * whole and names this group, its suite and the epoch the commit moves into.
 * What the server can check without the group's secrets; a device checks the
 * rest when it applies the commit or joins from the GroupInfo.
 */
export function commitFits(
    group: { groupId: Uint8Array; ciphersuite: number },
    epoch: bigint,
    commit: Uint8Array,
    groupInfo: Uint8Array
): boolean {
    const handshake = handshakeHeader(commit);
    const info = groupInfoHeader(groupInfo);
    return (
        handshake !== null &&
        info !== null &&
        sameGroupId(handshake.groupId, group.groupId) &&
        handshake.epoch === epoch &&
        sameGroupId(info.groupId, group.groupId) &&
        info.ciphersuite === group.ciphersuite &&
        info.epoch === epoch + 1n
    );
}

/**
 * Take a commit made in `epoch`: the group moves to `epoch + 1` and the commit,
 * then each Welcome, join the log - all or nothing. Refused with `staleEpoch`
 * when another commit got there first, and with `malformedCommit` when the
 * commit or its GroupInfo does not fit the group (`commitFits`): the GroupInfo
 * kept for rejoining is only ever replaced by one that does.
 */
export async function submitCommit(
    channelId: string,
    sender: string,
    epoch: bigint,
    commit: Uint8Array,
    welcomes: readonly { recipient: string; welcome: Uint8Array }[],
    groupInfo: Uint8Array,
    treeParts?: number
): Promise<{ epoch: bigint }> {
    return prisma.$transaction(async (tx) => {
        const group = await tx.mlsGroup.findUnique({
            where: { channelId },
            select: { groupId: true, ciphersuite: true, epoch: true }
        });
        if (!group) throw new MlsDeliveryRefusal("unknownGroup");
        if (group.epoch !== epoch) throw new MlsDeliveryRefusal("staleEpoch");
        if (
            !commitFits(
                { groupId: new Uint8Array(group.groupId), ciphersuite: group.ciphersuite },
                epoch,
                commit,
                groupInfo
            )
        )
            throw new MlsDeliveryRefusal("malformedCommit");
        const moved = await tx.mlsGroup.updateMany({
            where: { channelId, epoch },
            data: { epoch: epoch + 1n, groupInfo: Buffer.from(groupInfo) }
        });
        if (moved.count !== 1) {
            const known = await tx.mlsGroup.findUnique({
                where: { channelId },
                select: { channelId: true }
            });
            throw new MlsDeliveryRefusal(known ? "staleEpoch" : "unknownGroup");
        }
        await tx.mlsGroupEvent.create({
            data: { channelId, epoch, kind: "commit", sender, payload: Buffer.from(commit) }
        });
        const next = epoch + 1n;
        if (treeParts) {
            // The tree this commit left out, every part staged by the committer for the epoch it moves into.
            const staged = {
                channelId,
                epoch: next,
                sender,
                committed: false,
                parts: treeParts,
                part: { lt: treeParts }
            };
            if ((await tx.mlsTreePart.count({ where: staged })) !== treeParts)
                throw new MlsDeliveryRefusal("treeMissing");
            await tx.mlsTreePart.updateMany({ where: staged, data: { committed: true } });
        }
        // Staged parts nobody can commit any more (a lost race, a resend), and trees older than a Welcome still waits for.
        await tx.mlsTreePart.deleteMany({
            where: {
                channelId,
                OR: [
                    { committed: false, epoch: { lte: next } },
                    { epoch: { lte: next - TREE_EPOCHS } }
                ]
            }
        });
        if (next % PRUNE_EVERY_EPOCHS === 0n && next > RETAINED_EPOCHS)
            await tx.mlsGroupEvent.deleteMany({
                where: { channelId, epoch: { lt: next - RETAINED_EPOCHS } }
            });
        if (welcomes.length)
            await tx.mlsGroupEvent.createMany({
                data: welcomes.map(({ recipient, welcome }) => ({
                    channelId,
                    epoch: epoch + 1n,
                    kind: "welcome",
                    sender,
                    recipient,
                    payload: Buffer.from(welcome)
                }))
            });
        return { epoch: epoch + 1n };
    });
}

/**
 * Stage one part of the tree a large group's next commit leaves out
 * (`epoch` is the epoch that commit moves into). Overwrites this device's own
 * earlier upload of that part, so a retry or a resend never piles up; the
 * commit promotes the parts and drops every other staged one.
 */
export async function putTreePart(
    channelId: string,
    sender: string,
    epoch: bigint,
    part: number,
    parts: number,
    bytes: Uint8Array
): Promise<void> {
    if (part >= parts) throw new MlsDeliveryRefusal("treeMissing");
    const group = await prisma.mlsGroup.findUnique({
        where: { channelId },
        select: { epoch: true }
    });
    if (!group) throw new MlsDeliveryRefusal("unknownGroup");
    if (epoch !== group.epoch + 1n) throw new MlsDeliveryRefusal("staleEpoch");
    const data = { parts, bytes: Buffer.from(bytes), committed: false, createdAt: new Date() };
    await prisma.mlsTreePart.upsert({
        where: { channelId_epoch_sender_part: { channelId, epoch, sender, part } },
        create: { channelId, epoch, sender, part, ...data },
        update: data
    });
}

/** One part of the tree kept for `epoch`, and how many there are; null when that epoch's tree is inline or gone. */
export async function readTreePart(
    channelId: string,
    epoch: bigint,
    part: number
): Promise<{ parts: number; bytes: Uint8Array } | null> {
    const row = await prisma.mlsTreePart.findFirst({
        where: { channelId, epoch, part, committed: true },
        select: { parts: true, bytes: true }
    });
    return row && { parts: row.parts, bytes: new Uint8Array(row.bytes) };
}

/** An MLS application message (a history key, a control message) for the whole group. */
export async function sendApplication(
    channelId: string,
    sender: string,
    epoch: bigint,
    payload: Uint8Array
): Promise<void> {
    const group = await prisma.mlsGroup.findUnique({
        where: { channelId },
        select: { epoch: true }
    });
    if (!group) throw new MlsDeliveryRefusal("unknownGroup");
    if (epoch > group.epoch) throw new MlsDeliveryRefusal("staleEpoch");
    await prisma.mlsGroupEvent.create({
        data: { channelId, epoch, kind: "application", sender, payload: Buffer.from(payload) }
    });
}

/** The group's log after `afterSeq` that this device may read, in order. */
export async function readEvents(
    channelId: string,
    address: string,
    afterSeq: bigint,
    limit = MAX_EVENTS_PER_READ
) {
    const rows = await prisma.mlsGroupEvent.findMany({
        where: {
            channelId,
            seq: { gt: afterSeq },
            OR: [{ recipient: null }, { recipient: address }]
        },
        orderBy: { seq: "asc" },
        take: Math.min(Math.max(1, limit), MAX_EVENTS_PER_READ),
        select: { seq: true, epoch: true, kind: true, sender: true, payload: true }
    });
    return rows.map((row) => ({ ...row, payload: new Uint8Array(row.payload) }));
}

/**
 * Up to `limit` of these accounts that have a device with a key package in
 * this suite, so adding them to a group has something to claim. Reads a
 * bounded number of rows: an account not reached this time is reached once
 * the ones before it are in the group and no longer asked about.
 */
export async function accountsWithKeyPackages(
    userIds: readonly string[],
    ciphersuite: number,
    limit: number
): Promise<string[]> {
    if (!userIds.length) return [];
    const rows = await prisma.mlsKeyPackage.findMany({
        where: { userId: { in: [...new Set(userIds)] }, ciphersuite },
        select: { userId: true },
        take: MAX_KEY_PACKAGE_ROWS
    });
    return [...new Set(rows.map((row) => row.userId))].slice(0, limit);
}

/** The public halves of these accounts' keys; accounts without one are left out. */
export async function accountPublicKeys(userIds: readonly string[]) {
    return prisma.chatAccountKey.findMany({
        where: { userId: { in: [...new Set(userIds)].slice(0, MAX_CLAIM_USERS) } },
        select: { userId: true, akVersion: true, signPublicKey: true, hpkePublicKey: true }
    });
}

/** The signature key registered for one of `userId`'s devices; null when it has none (unknown, or retired). */
export async function deviceSignatureKey(
    userId: string,
    device: string
): Promise<Uint8Array | null> {
    const row = await prisma.mlsDevice.findUnique({
        where: { userId_device: { userId, device } },
        select: { signatureKey: true }
    });
    return row ? new Uint8Array(row.signatureKey) : null;
}

/**
 * Whether `writer` (`userId`, and the device address that signed the
 * envelopes) may store history-key envelopes of `epoch` for `recipients`:
 *
 * - an MLS epoch never above the group's current one, so nothing is written
 *   ahead for an epoch that does not exist yet;
 * - and the writer holds that epoch's key as far as the server can tell: its
 *   account has an envelope of it, its device sent the commit into it or a
 *   message in it, or its account sealed a message in it - or the envelopes are
 *   all for its own account at the group's current epoch (a member's device
 *   keeping its own copy of the key it just read).
 *
 * A key the server sealed (`SWEEP_EPOCH_FLOOR` and up) is passed on only by an
 * account holding an envelope of it.
 */
export async function historyKeyWriter(
    channelId: string,
    writer: { userId: string; address: string },
    epoch: bigint,
    recipients: readonly string[]
): Promise<boolean> {
    const group = await prisma.mlsGroup.findUnique({
        where: { channelId },
        select: { epoch: true }
    });
    if (!group) return false;
    const holds = () => holdsHistoryKey(channelId, epoch, writer.userId);
    if (epoch >= SWEEP_EPOCH_FLOOR) return holds();
    if (epoch < 0n || epoch > group.epoch) return false;
    if (epoch === group.epoch && recipients.every((recipient) => recipient === writer.userId))
        return true;
    if (await holds()) return true;
    const [event, sealed] = await Promise.all([
        prisma.mlsGroupEvent.findFirst({
            where: {
                channelId,
                sender: writer.address,
                OR: [
                    { kind: "commit", epoch: epoch - 1n },
                    { kind: "application", epoch }
                ]
            },
            select: { seq: true }
        }),
        prisma.chatMessage.findFirst({
            where: { channelId, authorId: writer.userId, e2eeEpoch: epoch },
            select: { id: true }
        })
    ]);
    return event !== null || sealed !== null;
}

/** Store history-key envelopes; one per (epoch, recipient), the first written wins. */
export async function putHistoryKeys(
    channelId: string,
    epoch: bigint,
    envelopes: readonly { recipient: string; envelope: Uint8Array }[]
): Promise<number> {
    const written = await prisma.chatHistoryKey.createMany({
        data: envelopes.map(({ recipient, envelope }) => ({
            channelId,
            epoch,
            recipient,
            envelope: Buffer.from(envelope)
        })),
        skipDuplicates: true
    });
    // Envelopes written now, not already there: who was given a key they lacked.
    return written?.count ?? 0;
}

/**
 * Up to `limit` accounts outside `except` holding an envelope of the
 * conversation's history key for the group's current epoch: who could still
 * open what is sealed next unless the epoch moves.
 */
export async function currentKeyHolders(
    channelId: string,
    except: readonly string[],
    limit: number
): Promise<string[]> {
    const group = await prisma.mlsGroup.findUnique({
        where: { channelId },
        select: { epoch: true }
    });
    if (!group) return [];
    const rows = await prisma.chatHistoryKey.findMany({
        where: { channelId, epoch: group.epoch, recipient: { notIn: [...new Set(except)] } },
        select: { recipient: true },
        take: Math.max(1, limit)
    });
    return [...new Set(rows.map((row) => row.recipient))].filter(
        (recipient) => !recipient.startsWith("ork:")
    );
}

/** Whether `recipient` has an envelope of the conversation's history key for `epoch`. */
export async function holdsHistoryKey(
    channelId: string,
    epoch: bigint,
    recipient: string
): Promise<boolean> {
    const row = await prisma.chatHistoryKey.findUnique({
        where: { channelId_epoch_recipient: { channelId, epoch, recipient } },
        select: { recipient: true }
    });
    return row !== null;
}

/** Server-sealed epochs `serverSealedEpochs` answers per call. */
export const GAP_EPOCHS = 8;

/**
 * The epochs at or below `upTo` whose history key the server sealed and then
 * forgot that `recipient` holds an envelope of, highest first, at most
 * `limit`: the migration's (`LEGACY_EPOCH`) and each annotation sweep's
 * (`SWEEP_EPOCH_FLOOR` .. `SWEEP_EPOCH_TOP`, which sit right below it). Only a
 * holder can pass such a key on, since nobody else, the server included, has it.
 */
export async function serverSealedEpochs(
    channelId: string,
    recipient: string,
    upTo?: bigint,
    limit = GAP_EPOCHS
): Promise<bigint[]> {
    const rows = await prisma.chatHistoryKey.findMany({
        where: {
            channelId,
            recipient,
            epoch:
                upTo === undefined
                    ? { gte: SWEEP_EPOCH_FLOOR }
                    : { gte: SWEEP_EPOCH_FLOOR, lte: upTo }
        },
        orderBy: { epoch: "desc" },
        select: { epoch: true },
        take: limit
    });
    return rows.map((row) => row.epoch);
}

/** Audience ids `legacyKeyGaps` checks per round trip. */
const GAP_SCAN = 500;

/**
 * The public account keys of `audience` members with no envelope of the
 * conversation's history key for `epoch`, at most `limit` of them: who a
 * member holding that key still has to seal it to. Members with no account key
 * are not listed - there is nothing to seal to yet.
 */
export async function legacyKeyGaps(
    channelId: string,
    epoch: bigint,
    audience: readonly string[],
    limit = MAX_CLAIM_USERS
) {
    const found: { userId: string; akVersion: number; hpkePublicKey: Uint8Array }[] = [];
    for (let at = 0; at < audience.length && found.length < limit; at += GAP_SCAN) {
        const slice = audience.slice(at, at + GAP_SCAN);
        const held = await prisma.chatHistoryKey.findMany({
            where: { channelId, epoch, recipient: { in: slice } },
            select: { recipient: true }
        });
        const have = new Set(held.map((row) => row.recipient));
        const missing = slice.filter((id) => !have.has(id));
        for (let from = 0; from < missing.length && found.length < limit; from += MAX_CLAIM_USERS) {
            const keys = await prisma.chatAccountKey.findMany({
                where: { userId: { in: missing.slice(from, from + MAX_CLAIM_USERS) } },
                select: { userId: true, akVersion: true, hpkePublicKey: true }
            });
            for (const key of keys)
                if (found.length < limit)
                    found.push({
                        userId: key.userId,
                        akVersion: key.akVersion,
                        hpkePublicKey: new Uint8Array(key.hpkePublicKey)
                    });
        }
    }
    return found;
}

/** Stuck-device reports this process received, by `${userId}/${channelId}` (BUG-0232). */
const stuckReports = new Map<string, { count: number; loggedAt: number }>();
/** One account and conversation is logged again no sooner than this; every report still counts. */
export const STUCK_LOG_EVERY_MS = 60 * 60 * 1000;
/** The most account-and-conversation pairs counted at once; the oldest is let go past it. */
const MOST_STUCK_PAIRS = 10_000;

/**
 * A device said sealed rows of a conversation waited on it past the bound and
 * still did not open (`report-stuck`, BUG-0232). The coordinator finds a stuck
 * device in the server log instead of waiting for somebody to notice: one line
 * per account and conversation at most every `STUCK_LOG_EVERY_MS`, naming the
 * account, the conversation, the device, how many rows, whether the device
 * holds the account key, and how many reports this process counted for the
 * pair. Never what a message says, and no key. Answers that count.
 */
export function noteStuckDevice(
    userId: string,
    device: string,
    channelId: string,
    rows: number,
    holdsAccountKey: boolean,
    now = Date.now()
): number {
    const pair = `${userId}/${channelId}`;
    const entry = stuckReports.get(pair) ?? { count: 0, loggedAt: -Infinity };
    entry.count += 1;
    stuckReports.delete(pair);
    stuckReports.set(pair, entry);
    while (stuckReports.size > MOST_STUCK_PAIRS)
        stuckReports.delete(stuckReports.keys().next().value!);
    if (now - entry.loggedAt >= STUCK_LOG_EVERY_MS) {
        entry.loggedAt = now;
        console.warn(
            `polaris: sealed messages stuck on a device: account=${userId} conversation=${channelId} device=${device} rows=${rows} holdsAccountKey=${holdsAccountKey} reports=${entry.count}`
        );
    }
    return entry.count;
}

/** Recent MLS epochs `epochKeyGaps` looks at per call. */
export const EPOCH_GAP_EPOCHS = 16;

/**
 * The members still missing the history key of a recent epoch that `holder`
 * holds, per epoch (newest first): in the audience, with an account key, no
 * envelope of that epoch, and able to read the epoch's newest sealed message
 * by the conversation's history rule (`historyFloorsOf`: earlier history shown
 * to newcomers, or a member already when it was sent) - so nobody gets a key
 * to messages a read would not show them. Epochs with no sealed message are left out:
 * there is nothing to read with their keys. At most `limit` gaps in all.
 *
 * `holder` holds an epoch when an envelope of it is sealed to them, or when
 * they sealed a message in it themselves (BUG-0232): a device that sealed
 * before its account had a key wrote no envelope for its own account, yet it
 * holds the key on the device, and is the only one that can pass it on.
 * Naming an epoch it does not hold costs nothing: that device seals nothing.
 */
export async function epochKeyGaps(
    channelId: string,
    holder: string,
    audience: readonly string[],
    limit = MAX_CLAIM_USERS
) {
    if (!audience.length) return [];
    const [enveloped, authored] = await Promise.all([
        prisma.chatHistoryKey.findMany({
            where: { channelId, recipient: holder, epoch: { lt: SWEEP_EPOCH_FLOOR } },
            orderBy: { epoch: "desc" },
            select: { epoch: true },
            take: EPOCH_GAP_EPOCHS
        }),
        prisma.chatMessage.groupBy({
            by: ["e2eeEpoch"],
            where: { channelId, authorId: holder, e2eeEpoch: { lt: SWEEP_EPOCH_FLOOR } },
            orderBy: { e2eeEpoch: "desc" },
            take: EPOCH_GAP_EPOCHS
        })
    ]);
    const epochs = new Set<bigint>(enveloped.map((row) => row.epoch));
    for (const row of authored) if (row.e2eeEpoch !== null) epochs.add(row.e2eeEpoch);
    const held = [...epochs]
        .sort((one, other) => (one < other ? 1 : one > other ? -1 : 0))
        .slice(0, EPOCH_GAP_EPOCHS)
        .map((epoch) => ({ epoch }));
    if (!held.length) return [];
    const sent = await prisma.chatMessage.groupBy({
        by: ["e2eeEpoch"],
        where: { channelId, e2eeEpoch: { in: held.map((row) => row.epoch) }, deletedAt: null },
        _max: { createdAt: true }
    });
    const lastSent = new Map(
        sent.flatMap((row) =>
            row.e2eeEpoch !== null && row._max.createdAt
                ? [[row.e2eeEpoch, row._max.createdAt] as const]
                : []
        )
    );
    // Who may read the epoch's newest message may hold its key: the rule a read is answered by (`historyFloorsOf`),
    // so history shown to a newcomer (the default) is history they can open, and history hidden stays shut.
    const floors = await historyFloorsOf(channelId, audience);
    const out: { epoch: bigint; accountKeys: { userId: string; hpkePublicKey: Uint8Array }[] }[] =
        [];
    let budget = limit;
    for (const { epoch } of held) {
        const at = lastSent.get(epoch);
        if (!at || budget <= 0) continue;
        const eligible = audience.filter((id) => id !== holder && readsFrom(floors, id, at));
        if (!eligible.length) continue;
        const gaps = await legacyKeyGaps(channelId, epoch, eligible, budget);
        if (gaps.length)
            out.push({
                epoch,
                accountKeys: gaps.map((gap) => ({
                    userId: gap.userId,
                    hpkePublicKey: gap.hpkePublicKey
                }))
            });
        budget -= gaps.length;
    }
    return out;
}

/** Every history-key envelope sealed to this recipient in the conversation, oldest epoch first. */
export async function historyKeys(
    channelId: string,
    recipient: string,
    fromEpoch = 0n,
    limit = MAX_EVENTS_PER_READ
) {
    const rows = await prisma.chatHistoryKey.findMany({
        where: { channelId, recipient, epoch: { gte: fromEpoch } },
        orderBy: { epoch: "asc" },
        take: Math.min(Math.max(1, limit), MAX_EVENTS_PER_READ),
        select: { epoch: true, envelope: true }
    });
    return rows.map((row) => ({ epoch: row.epoch, envelope: new Uint8Array(row.envelope) }));
}
