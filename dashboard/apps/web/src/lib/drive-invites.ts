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
import { DriveGrantRefused } from "@/lib/drive/grant-refusal";
import { decodeLater, scheduleOf, type Reach } from "@/lib/drive/grant-reach";
import { lockDriveGrant, setDriveAcl } from "@/lib/drive-acl-service";
import { normalizeRelPath, sharingLevelAllows, type DriveAction } from "@polaris/core";
import { shareRoleActions, shareRoleOf, type DriveShareRole } from "@/lib/drive-sharing";
import {
    assertShareAllowed,
    blockedAudiences,
    connectionGovernor,
    connectionGovernors,
    orgsBlockingRequester,
    SharingBlockedError
} from "@/lib/external-sharing";

/** How long an invitation waits for its person when no end date was given. */
const INVITE_TTL_MS = 30 * 24 * 60 * 60 * 1000;

/** The most open invitations the shared list shows one person. */
export const OPEN_INVITES_LISTED = 20;

/** How many remainders are read at a time. */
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

/** The grants a person holds on one item: those in force, and those that follow. */
interface Held {
    readonly reaches: readonly Reach[];
    readonly note: string | null;
}

/**
 * What this account already has on the invited item, or null for nothing.
 * `"denied"` while a deny names it. A rule whose date has passed and that still
 * owes a later part counts for that part: it is put back on a timer, and an
 * invitation accepted in between must not lose it.
 */
async function standingRule(
    db: Pick<typeof prisma, "driveAcl">,
    connectionId: string,
    path: string,
    userId: string
): Promise<Held | "denied" | null> {
    const row = await db.driveAcl.findFirst({
        where: { connectionId, path, principalType: "user", principalId: userId },
        select: { effect: true, actions: true, expiresAt: true, note: true, later: true }
    });
    if (!row) return null;
    const standing = row.expiresAt === null || row.expiresAt.getTime() > Date.now();
    if (row.effect === "deny") return standing ? "denied" : null;
    const reaches = [
        { actions: decodeActions(row.actions), expiresAt: row.expiresAt },
        ...decodeLater(row.later)
    ];
    return scheduleOf(reaches) ? { reaches, note: row.note } : null;
}

/**
 * What accepting an invitation leaves a person who already holds a share on the
 * same item. Accepting never takes access away, and no action outlives the date
 * its own grant gave it: the row is every action until the first of them ends,
 * and `after` is what each longer grant still gives once that date has passed,
 * to be put back then. Null when nothing of it is still in force.
 */
export function joined(
    held: Held | null,
    invite: { actions: string; expiresAt: Date | null; note: string | null }
): { row: Reach & { note: string | null }; after: Reach[] } | null {
    const offered = { actions: decodeActions(invite.actions), expiresAt: invite.expiresAt };
    const schedule = scheduleOf([...(held?.reaches ?? []), offered]);
    if (!schedule) return null;
    return {
        row: { ...schedule.row, note: invite.note ?? held?.note ?? null },
        after: schedule.after
    };
}

/** How opening an invitation went. */
export type InviteClaim = "claimed" | "refused" | "failed";

/**
 * Turn the one invitation whose link was opened into a share for this account.
 * A `failed` claim is one that may well go through when the link is opened again.
 *
 * Only that invitation, and only when its address is one this account has
 * verified: nothing else claims, so the sender learns which account holds an
 * address only from its owner accepting. One that the owning organization's
 * level refuses right now is left pending, not dropped, so loosening the level
 * lets the person in when they open it again. So is one on an item whose access
 * rules deny this person: a deny is only ever lifted by whoever runs those rules.
 */
export async function claimDriveInvite(userId: string, inviteId: string): Promise<InviteClaim> {
    if (!isUuid(inviteId)) return "refused";
    const addresses = await verifiedAddresses(userId);
    if (addresses.length === 0) return "refused";
    const invite = await prisma.driveInvite.findFirst({
        where: {
            id: inviteId,
            email: { in: addresses },
            claimedAt: null,
            lapsesAt: { gt: new Date() }
        }
    });
    if (!invite) return "refused";
    try {
        // The level may have stopped taking invitations since this one was sent.
        await assertShareAllowed(invite.connectionId, "invite");
        // Both or neither: a claim that left no share behind could never be
        // claimed again.
        const outcome = await prisma.$transaction(async (tx): Promise<InviteClaim> => {
            await lockDriveGrant(tx, {
                connectionId: invite.connectionId,
                path: invite.path,
                principalType: "user",
                principalId: userId
            });
            // It may have lapsed while this waited for the lock.
            if (invite.lapsesAt.getTime() <= Date.now()) return "refused";
            const held = await standingRule(tx, invite.connectionId, invite.path, userId);
            if (held === "denied") return "refused";
            const share = joined(held, invite);
            if (!share) return "refused";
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
            if (count === 0) return "failed";
            await setDriveAcl(
                {
                    connectionId: invite.connectionId,
                    path: invite.path,
                    principalType: "user",
                    principalId: userId,
                    effect: "allow",
                    createdById: invite.createdById,
                    ...share.row,
                    later: share.after
                },
                tx
            );
            return "claimed";
        });
        if (outcome !== "claimed") return outcome;
    } catch (caught) {
        if (caught instanceof SharingBlockedError) return "refused";
        console.error("polaris: a drive invitation could not be claimed:", caught);
        return "failed";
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
    return "claimed";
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
 *  - `failed`: it is theirs to accept, and accepting it did not go through;
 *  - `otherAddress`: it is for an address this account does not have.
 */
export type InviteLandingState =
    "claimed" | "lapsed" | "unverified" | "blocked" | "failed" | "otherAddress";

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

/**
 * Write what follows on one rule whose date has passed. The rule is read again
 * under the grant's own lock, so it is done once, and a share somebody stopped or
 * rewrote since is never brought back: either leaves no `later` behind. False when
 * nothing was put back.
 */
async function putBack(
    grant: { id: string; connectionId: string; path: string; principalId: string },
    now: Date
): Promise<boolean> {
    const principal = {
        connectionId: grant.connectionId,
        path: grant.path,
        principalType: "user" as const,
        principalId: grant.principalId
    };
    return prisma.$transaction(async (tx) => {
        await lockDriveGrant(tx, principal);
        const row = await tx.driveAcl.findFirst({
            where: { id: grant.id, effect: "allow", later: { not: null }, expiresAt: { lte: now } },
            select: { later: true, createdById: true }
        });
        if (!row) return false;
        const next = scheduleOf(decodeLater(row.later), now);
        if (!next) {
            await tx.driveAcl.updateMany({ where: { id: grant.id }, data: { later: null } });
            return false;
        }
        await setDriveAcl(
            {
                ...principal,
                ...next.row,
                effect: "allow",
                createdById: row.createdById,
                later: next.after
            },
            tx
        );
        return true;
    });
}

/**
 * Put back what an accepted invitation left for after an earlier end date (see
 * `joined`), on every rule whose date has passed. The owning organization's level
 * is asked like for any write: a rule it refuses keeps what it owes for when the
 * level loosens, and each page starts after the last, so none holds up the rest.
 */
export async function restoreDriveInviteRemainders(
    now: Date = new Date()
): Promise<{ restored: number }> {
    let restored = 0;
    let last: string | null = null;
    for (;;) {
        const due: { id: string; connectionId: string; path: string; principalId: string }[] =
            await prisma.driveAcl.findMany({
                where: {
                    principalType: "user",
                    effect: "allow",
                    later: { not: null },
                    expiresAt: { lte: now },
                    ...(last ? { id: { gt: last } } : {})
                },
                orderBy: { id: "asc" },
                take: RESTORE_BATCH,
                select: { id: true, connectionId: true, path: true, principalId: true }
            });
        const governors = await connectionGovernors(due.map((row) => row.connectionId));
        const blocked = await blockedAudiences(
            due.map((row) => ({
                governor: governors.get(row.connectionId) ?? null,
                principal: { type: "user", id: row.principalId }
            }))
        );
        for (const [index, grant] of due.entries()) {
            if (blocked[index]) continue;
            try {
                if (await putBack(grant, now)) restored += 1;
            } catch (caught) {
                if (caught instanceof SharingBlockedError) continue;
                console.error("polaris: the rest of a drive share could not be put back:", caught);
                // Dropped only when it can never be written; anything else is
                // tried again on the next pass.
                if (!(caught instanceof DriveGrantRefused)) continue;
                await prisma.driveAcl.updateMany({
                    where: { id: grant.id, expiresAt: { lte: now } },
                    data: { later: null }
                });
            }
        }
        if (due.length < RESTORE_BATCH) return { restored };
        last = due[due.length - 1]!.id;
    }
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
 * `claimDriveInvite`, with what it answered. Somebody without the address learns
 * only its masked form, and never whether another account claimed it.
 */
export async function inviteLanding(
    inviteId: string,
    userId: string,
    claim: InviteClaim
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
    if (!verified) return { maskedEmail, state: "unverified" };
    return { maskedEmail, state: claim === "failed" ? "failed" : "blocked" };
}
