/**
 * Sharing with an address that may have no account yet.
 *
 * Polaris has no outbound email channel for this, so nothing is sent and nothing
 * pretends to be: an invitation is a pending grant plus a link the sender copies
 * and hands over however they like. The link carries no authority. What turns the
 * pending grant into a real one is the recipient opening that invitation's own
 * page while signed in to an account that holds this exact address as a VERIFIED
 * one, which is the proof of ownership Polaris already has (`User.emailVerified`, and a `UserEmail`
 * with `verifiedAt`; both set only by a link read out of the mailbox, a provider
 * that vouched for the address, or an administrator). An address added to an
 * account without that proof claims nothing, so typing somebody else's address
 * into your own profile gets you nothing. Nothing claims one in the background -
 * not a sign-in, not a confirmed address, not a visit to the shared list - because
 * a claim tells the sender which account the address belongs to, and the
 * recipient has done nothing to say so until they accept.
 *
 * Claiming writes an ordinary DriveAcl row for that user, so from then on it is a
 * normal share: listed, revocable, subject to the owning organization's level.
 */

import { isUuid } from "@/lib/uuid";
import { prisma } from "@polaris/db";
import { appBaseUrl } from "@/lib/domain-service";
import { recordAudit } from "@/lib/audit-service";
import { lockDriveGrant, setDriveAcl } from "@/lib/drive-acl-service";
import { normalizeRelPath, sharingLevelAllows, type DriveAction } from "@polaris/core";
import { shareRoleActions, shareRoleOf, type DriveShareRole } from "@/lib/drive-sharing";
import {
    assertShareAllowed,
    connectionGovernor,
    connectionGovernors,
    orgsBlockingRequester,
    SharingBlockedError
} from "@/lib/external-sharing";

/** A claim with nothing left to put back later. */
const NO_REMAINDER = {
    afterActions: null,
    afterFrom: null,
    afterExpiresAt: null,
    claimedActions: null
};

/** How long an invitation waits for its person when no end date was given. */
const INVITE_TTL_MS = 30 * 24 * 60 * 60 * 1000;

/** The most open invitations the shared list shows one person. */
export const OPEN_INVITES_LISTED = 20;

/** The most remainders one pass puts back. */
const RESTORE_BATCH = 200;

/** The most pending invitations one item lists. */
export const INVITES_LISTED = 100;

export interface PendingInvite {
    readonly id: string;
    readonly email: string;
    readonly role: DriveShareRole | "custom";
    readonly expiresAt: string | null;
    readonly lapsesAt: string;
    /** The owning organization's level currently refuses an invitation. */
    readonly blocked: boolean;
}

function decodeActions(raw: string): DriveAction[] {
    try {
        const parsed: unknown = JSON.parse(raw);
        return Array.isArray(parsed)
            ? (parsed.filter((v) => typeof v === "string") as DriveAction[])
            : [];
    } catch {
        return [];
    }
}

/** The link the sender copies. It names the invitation, never grants it. */
export async function driveInviteUrl(inviteId: string): Promise<string> {
    return `${await appBaseUrl()}/drive/invite/${encodeURIComponent(inviteId)}`;
}

/** Every address on this account, lowercased, with whether it proved it can read it. */
async function accountAddresses(userId: string): Promise<Map<string, boolean>> {
    const [user, alternates] = await Promise.all([
        prisma.user.findUnique({
            where: { id: userId },
            select: { email: true, emailVerified: true }
        }),
        prisma.userEmail.findMany({
            where: { userId },
            select: { email: true, verifiedAt: true }
        })
    ]);
    const out = new Map(
        alternates.map((row) => [row.email.toLowerCase(), row.verifiedAt !== null])
    );
    if (user) {
        const primary = user.email.toLowerCase();
        out.set(primary, user.emailVerified || out.get(primary) === true);
    }
    return out;
}

/** Every address this account has proved it can read, lowercased. */
async function verifiedAddresses(userId: string): Promise<string[]> {
    return [...(await accountAddresses(userId))].flatMap(([email, verified]) =>
        verified ? [email] : []
    );
}

/** Leave (or replace) a pending invitation for one address on one item. */
export async function inviteByEmail(input: {
    readonly connectionId: string;
    readonly path: string;
    readonly email: string;
    readonly role: DriveShareRole;
    readonly note?: string | null;
    readonly expiresAt?: Date | null;
    readonly invitedById: string;
}): Promise<{ id: string; url: string }> {
    await assertShareAllowed(input.connectionId, "invite");
    const email = input.email.trim().toLowerCase();
    const path = normalizeRelPath(input.path);
    const data = {
        actions: JSON.stringify(shareRoleActions(input.role)),
        note: input.note?.trim() || null,
        expiresAt: input.expiresAt ?? null,
        lapsesAt: input.expiresAt ?? new Date(Date.now() + INVITE_TTL_MS),
        createdById: input.invitedById,
        claimedAt: null,
        claimedById: null,
        ...NO_REMAINDER
    };
    const row = await prisma.driveInvite.upsert({
        where: { connectionId_path_email: { connectionId: input.connectionId, path, email } },
        create: { connectionId: input.connectionId, path, email, ...data },
        update: data,
        select: { id: true }
    });
    return { id: row.id, url: await driveInviteUrl(row.id) };
}

/** Invitations waiting on one item, newest first. */
export async function listItemInvites(
    connectionId: string,
    path: string
): Promise<PendingInvite[]> {
    const [rows, governor] = await Promise.all([
        prisma.driveInvite.findMany({
            where: {
                connectionId,
                path: normalizeRelPath(path),
                claimedAt: null,
                lapsesAt: { gt: new Date() }
            },
            orderBy: { createdAt: "desc" },
            take: INVITES_LISTED,
            select: { id: true, email: true, actions: true, expiresAt: true, lapsesAt: true }
        }),
        connectionGovernor(connectionId)
    ]);
    const blocked = governor ? !sharingLevelAllows(governor.level, "invite") : false;
    return rows.map((row) => ({
        id: row.id,
        email: row.email,
        role: shareRoleOf(decodeActions(row.actions)),
        expiresAt: row.expiresAt?.toISOString() ?? null,
        lapsesAt: row.lapsesAt.toISOString(),
        blocked
    }));
}

/**
 * Withdraw an invitation, scoped to its connection so an id alone is not a key.
 * False once it was claimed: the share it became is what has to be stopped then.
 */
export async function revokeInvite(connectionId: string, inviteId: string): Promise<boolean> {
    const done = await prisma.driveInvite.deleteMany({
        where: { id: inviteId, connectionId, claimedAt: null }
    });
    return done.count > 0;
}

/** Whether an invitation on this connection has become a share. */
export async function inviteClaimed(connectionId: string, inviteId: string): Promise<boolean> {
    const row = await prisma.driveInvite.findFirst({
        where: { id: inviteId, connectionId, claimedAt: { not: null } },
        select: { id: true }
    });
    return row !== null;
}

/** The access rule this account already has on the invited item, while it applies. */
async function standingRule(
    db: Pick<typeof prisma, "driveAcl">,
    connectionId: string,
    path: string,
    userId: string
) {
    const row = await db.driveAcl.findFirst({
        where: { connectionId, path, principalType: "user", principalId: userId },
        select: { effect: true, actions: true, expiresAt: true, note: true }
    });
    return row && (row.expiresAt === null || row.expiresAt.getTime() > Date.now()) ? row : null;
}

/** One grant's reach: what it allows and when it stops, null being never. */
interface Reach {
    readonly actions: DriveAction[];
    readonly expiresAt: Date | null;
}

/** Whether `a` ends after `b`, a missing end date being the latest of all. */
function endsAfter(a: Date | null, b: Date | null): boolean {
    if (a === null) return b !== null;
    return b !== null && a.getTime() > b.getTime();
}

/**
 * What accepting an invitation leaves a person who already holds a share on the
 * same item. Accepting never takes access away, and no action outlives the date
 * its own grant gave it.
 *
 * One row (`row`) says it whenever both end together, or one covers the other's
 * actions and ends no earlier. Otherwise the row is every action until the
 * earlier date, and `after` is what the longer-lived grant still gives once that
 * date has passed - to be put back then, since a row holds a single end date.
 */
export function joined(
    held: { actions: string; expiresAt: Date | null; note: string | null; } | null,
    invite: { actions: string; expiresAt: Date | null; note: string | null; }
): { row: Reach & { note: string | null; }; after: Reach | null; } {
    const offered = decodeActions(invite.actions);
    if (!held) {
        const row = { actions: offered, expiresAt: invite.expiresAt, note: invite.note };
        return { row, after: null };
    }
    const owned = decodeActions(held.actions);
    const note = invite.note ?? held.note;
    const sameEnd =
        held.expiresAt === null
            ? invite.expiresAt === null
            : invite.expiresAt !== null && held.expiresAt.getTime() === invite.expiresAt.getTime();
    if (sameEnd) {
        const actions = [...new Set([...owned, ...offered])];
        return { row: { actions, expiresAt: held.expiresAt, note }, after: null };
    }
    const heldLonger = endsAfter(held.expiresAt, invite.expiresAt);
    const long: Reach = heldLonger
        ? { actions: owned, expiresAt: held.expiresAt }
        : { actions: offered, expiresAt: invite.expiresAt };
    const short: Reach = heldLonger
        ? { actions: offered, expiresAt: invite.expiresAt }
        : { actions: owned, expiresAt: held.expiresAt };
    if (short.actions.every((action) => long.actions.includes(action))) {
        return { row: { ...long, note }, after: null };
    }
    return {
        row: {
            actions: [...new Set([...long.actions, ...short.actions])],
            expiresAt: short.expiresAt,
            note
        },
        after: long
    };
}

/**
 * Turn the one invitation whose link was opened into a share for this account.
 * True when it was claimed.
 *
 * Only that invitation, and only when its address is one this account has
 * verified: nothing else claims, so the sender learns which account holds an
 * address only from its owner accepting. One that the owning organization's
 * level refuses right now is left pending, not dropped, so loosening the level
 * lets the person in when they open it again. So is one on an item whose access
 * rules deny this person: a deny is only ever lifted by whoever runs those rules.
 */
export async function claimDriveInvite(userId: string, inviteId: string): Promise<boolean> {
    if (!isUuid(inviteId)) return false;
    const addresses = await verifiedAddresses(userId);
    if (addresses.length === 0) return false;
    const invite = await prisma.driveInvite.findFirst({
        where: {
            id: inviteId,
            email: { in: addresses },
            claimedAt: null,
            lapsesAt: { gt: new Date() }
        }
    });
    if (!invite) return false;
    try {
        // Both or neither: a claim that left no share behind could never be
        // claimed again.
        const taken = await prisma.$transaction(async (tx) => {
            await lockDriveGrant(tx, {
                connectionId: invite.connectionId,
                path: invite.path,
                principalType: "user",
                principalId: userId
            });
            const held = await standingRule(tx, invite.connectionId, invite.path, userId);
            if (held?.effect === "deny") return false;
            const { row, after } = joined(held, invite);
            // Taken before it is granted: one withdrawn or replaced since it was
            // read matches nothing here, and must not become the share it was.
            const { count } = await tx.driveInvite.updateMany({
                where: {
                    id: invite.id,
                    claimedAt: null,
                    actions: invite.actions,
                    note: invite.note,
                    expiresAt: invite.expiresAt,
                    lapsesAt: invite.lapsesAt,
                    createdById: invite.createdById
                },
                data: {
                    claimedAt: new Date(),
                    claimedById: userId,
                    ...(after && row.expiresAt
                        ? {
                              afterActions: JSON.stringify(after.actions),
                              afterFrom: row.expiresAt,
                              afterExpiresAt: after.expiresAt,
                              claimedActions: JSON.stringify(row.actions)
                          }
                        : {})
                }
            });
            if (count === 0) return false;
            await setDriveAcl(
                {
                    connectionId: invite.connectionId,
                    path: invite.path,
                    principalType: "user",
                    principalId: userId,
                    effect: "allow",
                    createdById: invite.createdById,
                    ...row
                },
                tx
            );
            return true;
        });
        if (!taken) return false;
    } catch (caught) {
        if (!(caught instanceof SharingBlockedError)) {
            console.error("polaris: a drive invitation could not be claimed:", caught);
        }
        return false;
    }
    const governor = await connectionGovernor(invite.connectionId);
    await recordAudit({
        actorId: userId,
        action: "drive.share.invite.claim",
        targetType: "connection",
        targetId: invite.connectionId,
        ...(governor ? { orgId: governor.orgId } : {}),
        metadata: { path: invite.path, inviteId: invite.id, invitedBy: invite.createdById }
    });
    return true;
}

/** One invitation waiting for the account to open it, as the shared list shows it. */
export interface OpenInvite {
    readonly id: string;
    /** The item's name: its last path segment, or the storage's own name. */
    readonly name: string;
    /** Who sent it. */
    readonly sender: string;
}

/**
 * The invitations this account may open now: for an address it has verified, not
 * lapsed, not claimed, and not held back by the owning organization's level. Just
 * a list - opening one is what accepts it - and bounded.
 */
export async function listOpenInvites(userId: string): Promise<OpenInvite[]> {
    const addresses = await verifiedAddresses(userId);
    if (addresses.length === 0) return [];
    const rows = await prisma.driveInvite.findMany({
        where: { email: { in: addresses }, claimedAt: null, lapsesAt: { gt: new Date() } },
        orderBy: { createdAt: "desc" },
        take: OPEN_INVITES_LISTED,
        select: { id: true, connectionId: true, path: true, createdById: true }
    });
    if (rows.length === 0) return [];
    const governors = await connectionGovernors(rows.map((row) => row.connectionId));
    const shut = await orgsBlockingRequester(userId, [
        ...new Set([...governors.values()].map((governor) => governor.orgId))
    ]);
    const shown = rows.filter((row) => {
        const governor = governors.get(row.connectionId);
        return (
            !governor || (sharingLevelAllows(governor.level, "invite") && !shut.has(governor.orgId))
        );
    });
    if (shown.length === 0) return [];
    const [connections, senders] = await Promise.all([
        prisma.storageConnection.findMany({
            where: { id: { in: [...new Set(shown.map((row) => row.connectionId))] } },
            select: { id: true, name: true }
        }),
        prisma.user.findMany({
            where: { id: { in: [...new Set(shown.map((row) => row.createdById))] } },
            select: { id: true, name: true, username: true }
        })
    ]);
    const storage = new Map(connections.map((row) => [row.id, row.name]));
    const people = new Map(senders.map((row) => [row.id, row.name || row.username || ""]));
    return shown.map((row) => ({
        id: row.id,
        name: row.path.split("/").filter(Boolean).pop() || storage.get(row.connectionId) || "",
        sender: people.get(row.createdById) ?? ""
    }));
}
/**
 * Where one invitation stands for the account looking at it:
 *
 *  - `claimed`: this account has it;
 *  - `lapsed`: nobody claimed it in time;
 *  - `unverified`: the address is on this account and not confirmed yet;
 *  - `blocked`: the address is confirmed and the owner's rules hold it back;
 *  - `otherAddress`: it is for an address this account does not have.
 */
export type InviteLandingState = "claimed" | "lapsed" | "unverified" | "blocked" | "otherAddress";

/** How long an invitation is kept once it was claimed or has lapsed, so its link
 *  still says what happened to it. */
export const INVITE_KEPT_MS = 30 * 24 * 60 * 60 * 1000;

/** The most invitations one pass removes. */
const PRUNE_BATCH = 500;

/**
 * Remove invitations claimed or lapsed longer ago than `INVITE_KEPT_MS`, and the
 * addresses on them. One batch per pass; `more` says whether others are due.
 */
export async function pruneDriveInvites(
    now: Date = new Date()
): Promise<{ removed: number; more: boolean }> {
    const before = new Date(now.getTime() - INVITE_KEPT_MS);
    // A remainder still to be put back keeps its row, whatever its age.
    const over = {
        afterActions: null,
        OR: [{ claimedAt: { lt: before } }, { lapsesAt: { lt: before } }]
    };
    const due = await prisma.driveInvite.findMany({
        where: over,
        take: PRUNE_BATCH,
        select: { id: true }
    });
    if (due.length === 0) return { removed: 0, more: false };
    const { count } = await prisma.driveInvite.deleteMany({
        where: { id: { in: due.map((row) => row.id) }, ...over }
    });
    return { removed: count, more: due.length === PRUNE_BATCH };
}

function sameActions(stored: string, wanted: string | null): boolean {
    if (wanted === null) return false;
    const left = new Set(decodeActions(stored));
    const right = new Set(decodeActions(wanted));
    return left.size === right.size && [...left].every((action) => right.has(action));
}

/**
 * Put back what an accepted invitation left for after the earlier of two end
 * dates (see `joined`). Once the row the claim wrote has ended, the longer-lived
 * grant's actions are written over it - but only while that row is still exactly
 * what the claim wrote: a share somebody stopped or changed since is never
 * brought back. The remainder is taken before it is written, under the grant's
 * own lock, so it is put back once; the owning organization's level is asked like
 * for any write, and a refusal leaves it pending for when the level loosens.
 */
export async function restoreDriveInviteRemainders(
    now: Date = new Date()
): Promise<{ restored: number; more: boolean; }> {
    const due = await prisma.driveInvite.findMany({
        where: { afterActions: { not: null }, afterFrom: { lte: now } },
        orderBy: { afterFrom: "asc" },
        take: RESTORE_BATCH
    });
    let restored = 0;
    for (const invite of due) {
        try {
            const put = await prisma.$transaction(async (tx) => {
                if (!invite.claimedById || !invite.afterActions || !invite.afterFrom) return false;
                const principal = {
                    connectionId: invite.connectionId,
                    path: invite.path,
                    principalType: "user" as const,
                    principalId: invite.claimedById
                };
                await lockDriveGrant(tx, principal);
                const { count } = await tx.driveInvite.updateMany({
                    where: {
                        id: invite.id,
                        afterActions: invite.afterActions,
                        afterFrom: invite.afterFrom
                    },
                    data: NO_REMAINDER
                });
                if (count === 0) return false;
                const row = await tx.driveAcl.findFirst({
                    where: principal,
                    select: { effect: true, actions: true, expiresAt: true, createdById: true }
                });
                const exact =
                    row !== null &&
                    row.effect === "allow" &&
                    row.expiresAt?.getTime() === invite.afterFrom.getTime() &&
                    row.createdById === invite.createdById &&
                    sameActions(row.actions, invite.claimedActions);
                if (!exact) return false;
                if (invite.afterExpiresAt && invite.afterExpiresAt.getTime() <= now.getTime()) {
                    return false;
                }
                await setDriveAcl(
                    {
                        ...principal,
                        effect: "allow",
                        createdById: row.createdById,
                        actions: decodeActions(invite.afterActions),
                        expiresAt: invite.afterExpiresAt
                    },
                    tx
                );
                return true;
            });
            if (put) restored += 1;
        } catch (caught) {
            if (caught instanceof SharingBlockedError) continue;
            console.error("polaris: a drive invitation remainder could not be restored:", caught);
            // Dropped, so one that can never be written is not tried every pass.
            await prisma.driveInvite.updateMany({
                where: { id: invite.id, afterActions: invite.afterActions },
                data: NO_REMAINDER
            });
        }
    }
    return { restored, more: due.length === RESTORE_BATCH };
}
/** What the landing page says about one invitation, with the address masked. */
export interface InviteLanding {
    readonly maskedEmail: string;
    readonly state: InviteLandingState;
}

function mask(email: string): string {
    const [local = "", domain = ""] = email.split("@");
    return `${local.slice(0, 1)}***@${domain}`;
}

/**
 * The invitation a link names as this account may know it, or null. Asked after
 * `claimDriveInvite`. Somebody without the address learns only its masked form,
 * and never whether another account claimed it.
 */
export async function inviteLanding(
    inviteId: string,
    userId: string
): Promise<InviteLanding | null> {
    if (!isUuid(inviteId)) return null;
    const row = await prisma.driveInvite.findUnique({
        where: { id: inviteId },
        select: { email: true, claimedById: true, lapsesAt: true }
    });
    if (!row) return null;
    const maskedEmail = mask(row.email);
    if (row.claimedById === userId) return { maskedEmail, state: "claimed" };
    if (row.lapsesAt.getTime() <= Date.now()) return { maskedEmail, state: "lapsed" };
    const verified = (await accountAddresses(userId)).get(row.email);
    if (verified === undefined) return { maskedEmail, state: "otherAddress" };
    return { maskedEmail, state: verified ? "blocked" : "unverified" };
}
