/**
 * Sharing with an address that may have no account yet.
 *
 * Polaris has no outbound email channel for this, so nothing is sent and nothing
 * pretends to be: an invitation is a pending grant plus a link the sender copies
 * and hands over however they like. The link carries no authority. What turns the
 * pending grant into a real one is the recipient signing in - or registering -
 * with an account that holds this exact address as a VERIFIED one, which is the
 * proof of ownership Polaris already has (`User.emailVerified`, and a `UserEmail`
 * with `verifiedAt`; both set only by a link read out of the mailbox, a provider
 * that vouched for the address, or an administrator). An address added to an
 * account without that proof claims nothing, so typing somebody else's address
 * into your own profile gets you nothing.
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
    SharingBlockedError
} from "@/lib/external-sharing";

/** How long an invitation waits for its person when no end date was given. */
const INVITE_TTL_MS = 30 * 24 * 60 * 60 * 1000;

/** The most invitations one sign-in claims, so a flooded address is bounded work. */
const CLAIM_BATCH = 50;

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
export async function verifiedAddresses(userId: string): Promise<string[]> {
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
        claimedById: null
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

/**
 * What an invitation adds to a share its person already holds: every action of
 * both and the later end date, so accepting one never takes anything away.
 */
function joined(
    held: { actions: string; expiresAt: Date | null; note: string | null } | null,
    invite: { actions: string; expiresAt: Date | null; note: string | null }
): { actions: DriveAction[]; expiresAt: Date | null; note: string | null } {
    const offered = decodeActions(invite.actions);
    if (!held) return { actions: offered, expiresAt: invite.expiresAt, note: invite.note };
    return {
        actions: [...new Set([...decodeActions(held.actions), ...offered])],
        expiresAt:
            held.expiresAt === null || invite.expiresAt === null
                ? null
                : new Date(Math.max(held.expiresAt.getTime(), invite.expiresAt.getTime())),
        note: invite.note ?? held.note
    };
}

/**
 * Turn every open invitation addressed to one of this account's verified
 * addresses into a share. Returns how many were claimed.
 *
 * One that the owning organization's level refuses right now is left pending, not
 * dropped, so loosening the level lets the person in on their next sign-in. So is
 * one on an item whose access rules deny this person: a deny is only ever lifted
 * by whoever runs those rules. A failure of one never stops the rest or the sign-in that asked.
 *
 * `opened` is the invitation whose link was followed: it is tried whatever the
 * batch holds, so older ones the rules keep refusing never stand in its way.
 */
export async function claimDriveInvites(userId: string, opened?: string): Promise<number> {
    const addresses = await verifiedAddresses(userId);
    if (addresses.length === 0) return 0;
    const open = { email: { in: addresses }, claimedAt: null, lapsesAt: { gt: new Date() } };
    const [named, batch] = await Promise.all([
        opened && isUuid(opened)
            ? prisma.driveInvite.findMany({ where: { id: opened, ...open }, take: 1 })
            : [],
        prisma.driveInvite.findMany({
            where: open,
            orderBy: { createdAt: "asc" },
            take: CLAIM_BATCH
        })
    ]);
    const invites = [...named, ...batch.filter((one) => one.id !== named[0]?.id)];
    let claimed = 0;
    for (const invite of invites) {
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
                    data: { claimedAt: new Date(), claimedById: userId }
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
                        ...joined(held, invite)
                    },
                    tx
                );
                return true;
            });
            if (!taken) continue;
        } catch (caught) {
            if (!(caught instanceof SharingBlockedError)) {
                console.error("polaris: a drive invitation could not be claimed:", caught);
            }
            continue;
        }
        claimed += 1;
        const governor = await connectionGovernor(invite.connectionId);
        await recordAudit({
            actorId: userId,
            action: "drive.share.invite.claim",
            targetType: "connection",
            targetId: invite.connectionId,
            ...(governor ? { orgId: governor.orgId } : {}),
            metadata: { path: invite.path, inviteId: invite.id, invitedBy: invite.createdById }
        });
    }
    return claimed;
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
    const over = { OR: [{ claimedAt: { lt: before } }, { lapsesAt: { lt: before } }] };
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
 * `claimDriveInvites`. Somebody without the address learns only its masked form,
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
