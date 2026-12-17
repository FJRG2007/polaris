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

import { prisma } from "@polaris/db";
import { appBaseUrl } from "@/lib/domain-service";
import { recordAudit } from "@/lib/audit-service";
import { setDriveAcl } from "@/lib/drive-acl-service";
import { normalizeRelPath, sharingLevelAllows, type DriveAction } from "@polaris/core";
import { shareRoleActions, shareRoleOf, type DriveShareRole } from "@/lib/drive-sharing";
import { assertShareAllowed, connectionGovernor, SharingBlockedError } from "@/lib/external-sharing";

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
        return Array.isArray(parsed) ? (parsed.filter((v) => typeof v === "string") as DriveAction[]) : [];
    } catch {
        return [];
    }
}

/** The link the sender copies. It names the invitation, never grants it. */
export async function driveInviteUrl(inviteId: string): Promise<string> {
    return `${await appBaseUrl()}/drive/invite/${encodeURIComponent(inviteId)}`;
}

/** Every address this account has proved it can read, lowercased. */
export async function verifiedAddresses(userId: string): Promise<string[]> {
    const [user, alternates] = await Promise.all([
        prisma.user.findUnique({ where: { id: userId }, select: { email: true, emailVerified: true } }),
        prisma.userEmail.findMany({
            where: { userId, verifiedAt: { not: null } },
            select: { email: true }
        })
    ]);
    const out = new Set(alternates.map((row) => row.email.toLowerCase()));
    if (user?.emailVerified) out.add(user.email.toLowerCase());
    return [...out];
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

/** Withdraw an invitation, scoped to its connection so an id alone is not a key. */
export async function revokeInvite(connectionId: string, inviteId: string): Promise<boolean> {
    const done = await prisma.driveInvite.deleteMany({ where: { id: inviteId, connectionId } });
    return done.count > 0;
}

/**
 * Turn every open invitation addressed to one of this account's verified
 * addresses into a share. Returns how many were claimed.
 *
 * One that the owning organization's level refuses right now is left pending, not
 * dropped, so loosening the level lets the person in on their next sign-in. A
 * failure of one never stops the rest or the sign-in that asked.
 */
export async function claimDriveInvites(userId: string): Promise<number> {
    const addresses = await verifiedAddresses(userId);
    if (addresses.length === 0) return 0;
    const invites = await prisma.driveInvite.findMany({
        where: { email: { in: addresses }, claimedAt: null, lapsesAt: { gt: new Date() } },
        orderBy: { createdAt: "asc" },
        take: CLAIM_BATCH
    });
    let claimed = 0;
    for (const invite of invites) {
        try {
            await setDriveAcl({
                connectionId: invite.connectionId,
                path: invite.path,
                principalType: "user",
                principalId: userId,
                actions: decodeActions(invite.actions),
                effect: "allow",
                createdById: invite.createdById,
                expiresAt: invite.expiresAt,
                note: invite.note
            });
        } catch (caught) {
            if (!(caught instanceof SharingBlockedError)) {
                console.error("polaris: a drive invitation could not be claimed:", caught);
            }
            continue;
        }
        const marked = await prisma.driveInvite.updateMany({
            where: { id: invite.id, claimedAt: null },
            data: { claimedAt: new Date(), claimedById: userId }
        });
        if (marked.count === 0) continue;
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

/** Claim for whoever already holds this address as a verified one - an existing
 *  account is let in at once, with no difference in what the sender is told. */
export async function claimForAddress(email: string): Promise<void> {
    const address = email.trim().toLowerCase();
    const [primary, alternate] = await Promise.all([
        prisma.user.findFirst({
            where: { email: { equals: address, mode: "insensitive" }, emailVerified: true },
            select: { id: true }
        }),
        prisma.userEmail.findFirst({
            where: { email: address, verifiedAt: { not: null } },
            select: { userId: true }
        })
    ]);
    const ids = new Set([primary?.id, alternate?.userId].filter((id): id is string => Boolean(id)));
    for (const id of ids) await claimDriveInvites(id);
}

/** What the landing page says about one invitation, with the address masked. */
export interface InviteLanding {
    readonly name: string;
    readonly maskedEmail: string;
    readonly state: "pending" | "claimed" | "lapsed";
}

function mask(email: string): string {
    const [local = "", domain = ""] = email.split("@");
    return `${local.slice(0, 1)}***@${domain}`;
}

/** The invitation a link names, or null. Reveals nothing beyond the masked address. */
export async function inviteLanding(inviteId: string): Promise<InviteLanding | null> {
    if (!/^[0-9a-f-]{36}$/i.test(inviteId)) return null;
    const row = await prisma.driveInvite.findUnique({
        where: { id: inviteId },
        select: {
            path: true,
            email: true,
            claimedAt: true,
            lapsesAt: true,
            connection: { select: { name: true } }
        }
    });
    if (!row) return null;
    const segments = row.path.split("/").filter(Boolean);
    return {
        name: segments[segments.length - 1] ?? row.connection.name,
        maskedEmail: mask(row.email),
        state: row.claimedAt ? "claimed" : row.lapsesAt.getTime() <= Date.now() ? "lapsed" : "pending"
    };
}
