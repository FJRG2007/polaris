"use server";

/**
 * Sharing a file or folder with somebody on this instance.
 *
 * Everything here is an ownership operation: only whoever owns the storage the
 * item is on (or an administrator) may hand it out, so somebody who was given
 * write access cannot pass it on. That rule is the same one the access rules
 * screen enforces, and is checked here rather than trusted from the browser.
 *
 * Who may be offered as a recipient is a privacy question, not a Drive one, so
 * it goes through the instance's people search: nothing is listed, a search of
 * one letter finds nobody, and anybody who has taken themselves out of being
 * found stays out of it. A Drive screen is not a way around that.
 */

import type { z } from "zod";
import { getTranslations } from "@/lib/i18n/request";
import { prisma } from "@polaris/db";
import { revalidatePath } from "next/cache";
import { isUuid } from "@/lib/uuid";
import { requireUser, type SessionUser } from "@/lib/session";
import { getUserGroupIds } from "@polaris/auth";
import { findPeople } from "@/lib/people-search";
import { rateLimit } from "@/lib/rate-limit-service";
import { findShareOrgs } from "@/lib/org-share-search";
import { refusedAudienceText, sharingRefusal } from "@/lib/external-sharing-message";
import {
    blockedAudiences,
    connectionGovernor,
    judgeRecipients,
    type SharePrincipal
} from "@/lib/external-sharing";
import type {
    ItemShare,
    OfferedGroup,
    OfferedPerson,
    PendingInvite,
    RecipientStanding,
    ShareContext
} from "./sharing-types";
import { recordAudit } from "@/lib/audit-service";
import { listDriveAcls } from "@/lib/drive-acl-service";
import { canManageDriveConnection } from "@/lib/drive-authz";
import { inviteByEmail, inviteClaimed, listItemInvites, revokeInvite } from "@/lib/drive-invites";
import {
    DEFAULT_EXTERNAL_SHARING_LEVEL,
    inviteByEmailInputSchema,
    normalizeRelPath,
    orgShareSearchSchema,
    shareItemInputSchema,
    type FoundOrg
} from "@polaris/core";
import {
    listSharedByMe,
    listSharedWithMe,
    shareRoleOf,
    shareWithPerson,
    stopSharing,
    type SharedItem
} from "@/lib/drive-sharing";

/** Ensure the caller owns the storage the item is on (or is an admin, or holds
 *  the organization's Drive when the storage is a company shelf nobody owns). */
async function requireOwner(connectionId: string): Promise<string> {
    const user = await requireUser();
    if (!(await canManageDriveConnection(user.id, user.isAdmin, connectionId))) {
        throw new Error("Only the owner can share this");
    }
    return user.id;
}

/**
 * What picking each of these recipients means for an item on this connection, in
 * the order given. Answered only to whoever may share from it: anybody else would
 * be asking an organization who is on its roster.
 */
async function standingsFor(
    user: SessionUser,
    connectionId: string | undefined,
    principals: readonly SharePrincipal[]
): Promise<RecipientStanding[]> {
    const unknown = principals.map(() => ({}));
    if (!connectionId || !isUuid(connectionId) || principals.length === 0) return unknown;
    if (!(await canManageDriveConnection(user.id, user.isAdmin, connectionId))) return unknown;
    const governor = await connectionGovernor(connectionId);
    if (!governor) return unknown;
    const judged = await judgeRecipients(governor, principals);
    return Promise.all(
        judged.map(async ({ outside, blocked }) => ({
            outside,
            ...(blocked ? { unavailable: await refusedAudienceText(governor.level, blocked) } : {})
        }))
    );
}

/**
 * Who this account may offer the item to. Two letters at least, nothing listed.
 * With the connection the item is on, each one also says whether its
 * organization's level refuses them, so nobody is offered and then turned down.
 */
export async function findSharePeopleAction(
    query: string,
    connectionId?: string
): Promise<{ results?: OfferedPerson[]; withheld?: number }> {
    const user = await requireUser();
    // Not `reachableOnly`: this is not a message, and somebody with the chat
    // switched off can still be given a folder.
    const found = await findPeople(user, String(query ?? ""), { reachableOnly: false });
    const standings = await standingsFor(
        user,
        connectionId,
        found.people.map((person) => ({ type: "user", id: person.id }))
    );
    return {
        results: found.people.map((person, index) => ({ ...person, ...standings[index] })),
        withheld: found.withheld
    };
}

/**
 * The groups this account may share with.
 *
 * Its own, and no others. A group is a list of people, so offering every group
 * on the instance would answer "who is organized into what here" to anybody with
 * a file - which is the same directory question the people search refuses.
 */
export async function myShareGroupsAction(connectionId?: string): Promise<OfferedGroup[]> {
    const user = await requireUser();
    // An administrator already runs the groups screen, so withholding the list
    // from them would only mean opening another tab to read it.
    const ids = user.isAdmin ? null : await getUserGroupIds(user.id);
    if (ids && ids.length === 0) return [];
    const groups = await prisma.group.findMany({
        where: ids ? { id: { in: ids } } : {},
        orderBy: { name: "asc" },
        select: { id: true, name: true }
    });
    const standings = await standingsFor(
        user,
        connectionId,
        groups.map((group) => ({ type: "group", id: group.id }))
    );
    return groups.map((group, index) => ({
        type: "group" as const,
        id: group.id,
        name: group.name,
        ...standings[index]
    }));
}

/** Who may be offered the item as an organization. Nothing is listed: see `findShareOrgs`. */
export async function findShareOrgsAction(query: string): Promise<{ results?: FoundOrg[] }> {
    const user = await requireUser();
    const parsed = orgShareSearchSchema.safeParse({ query: String(query ?? "") });
    if (!parsed.success) return { results: [] };
    // A search that is also an existence check for a handle is rate limited per
    // account, so it cannot be used to walk the namespace.
    const allowed = await rateLimit(`share-org-search:${user.id}`, 60, 60_000);
    if (!allowed.ok) return { results: [] };
    return { results: await findShareOrgs(user.id, parsed.data.query) };
}

/** The organization whose rules govern a connection, for stamping its audit lines. */
async function auditOrg(connectionId: string): Promise<{ orgId?: string }> {
    const governor = await connectionGovernor(connectionId);
    return governor ? { orgId: governor.orgId } : {};
}

/** The date a form wrote, or a reason it is not one. */
async function parseExpiry(
    raw: string | undefined
): Promise<{ date: Date | null; error?: string }> {
    if (!raw) return { date: null };
    const t = await getTranslations("drive");
    const date = new Date(raw);
    if (Number.isNaN(date.getTime())) return { date: null, error: t("errors.notADate") };
    if (date.getTime() <= Date.now()) return { date: null, error: t("errors.futureDate") };
    return { date };
}

/** Give somebody an item, or change what they may do with one they already have. */
export async function shareItemAction(
    input: z.input<typeof shareItemInputSchema>
): Promise<{ error?: string }> {
    const parsed = shareItemInputSchema.safeParse(input);
    if (!parsed.success) {
        return {
            error:
                parsed.error.issues[0]?.message ??
                (await getTranslations("drive"))("errors.notShareable")
        };
    }
    const share = parsed.data;
    const userId = await requireOwner(share.connectionId);

    const expiry = await parseExpiry(share.expiresAt);
    if (expiry.error) return { error: expiry.error };

    const path = normalizeRelPath(share.path);
    const before = await prisma.driveAcl.findFirst({
        where: {
            connectionId: share.connectionId,
            path,
            principalType: share.principalType,
            principalId: share.principalId
        },
        select: { id: true }
    });

    try {
        await shareWithPerson({
            connectionId: share.connectionId,
            path: share.path,
            principalType: share.principalType,
            principalId: share.principalId,
            role: share.role,
            note: share.note ?? null,
            expiresAt: expiry.date,
            sharedById: userId
        });
    } catch (caught) {
        const refusal = await sharingRefusal(caught);
        if (refusal) return { error: refusal };
        return {
            error:
                caught instanceof Error
                    ? caught.message
                    : (await getTranslations("drive"))("errors.shareFailed")
        };
    }

    await recordAudit({
        actorId: userId,
        action: before ? "drive.share.change" : "drive.share.person",
        targetType: "connection",
        targetId: share.connectionId,
        ...(await auditOrg(share.connectionId)),
        metadata: {
            path,
            principal: `${share.principalType}:${share.principalId}`,
            role: share.role
        }
    });
    revalidatePath("/drive");
    revalidatePath("/drive/shared");
    return {};
}

/**
 * Leave a pending share for an address, and answer with the link to copy.
 *
 * Nothing is sent: Polaris has no outbound email channel, and the screen says so.
 * The answer is the same whether or not the address has an account, so this is no
 * way to learn who has one.
 */
export async function inviteByEmailAction(
    input: z.input<typeof inviteByEmailInputSchema>
): Promise<{ url?: string; error?: string }> {
    const parsed = inviteByEmailInputSchema.safeParse(input);
    if (!parsed.success) {
        return {
            error:
                parsed.error.issues[0]?.message ??
                (await getTranslations("drive"))("errors.notShareable")
        };
    }
    const invite = parsed.data;
    const userId = await requireOwner(invite.connectionId);
    const allowed = await rateLimit(`drive-invite:${userId}`, 60, 60 * 60_000);
    if (!allowed.ok) return { error: (await getTranslations("drive"))("errors.tooManyInvites") };

    const expiry = await parseExpiry(invite.expiresAt);
    if (expiry.error) return { error: expiry.error };

    let created: { id: string; url: string };
    try {
        created = await inviteByEmail({
            connectionId: invite.connectionId,
            path: invite.path,
            email: invite.email,
            role: invite.role,
            note: invite.note ?? null,
            expiresAt: expiry.date,
            invitedById: userId
        });
    } catch (caught) {
        const refusal = await sharingRefusal(caught);
        if (refusal) return { error: refusal };
        return { error: (await getTranslations("drive"))("errors.shareFailed") };
    }
    await recordAudit({
        actorId: userId,
        action: "drive.share.invite",
        targetType: "connection",
        targetId: invite.connectionId,
        ...(await auditOrg(invite.connectionId)),
        metadata: { path: normalizeRelPath(invite.path), inviteId: created.id, role: invite.role }
    });
    // Never claimed from here, even when an account already holds the address: the
    // pending row turning into a name would tell the sender whose address it is.
    // The recipient claims it by opening the link or signing in.
    revalidatePath("/drive/shared");
    return { url: created.url };
}

/** Withdraw a pending invitation. */
export async function revokeInviteAction(
    connectionId: string,
    inviteId: string
): Promise<{ error?: string }> {
    let userId: string;
    try {
        userId = await requireOwner(connectionId);
    } catch (caught) {
        return {
            error:
                caught instanceof Error
                    ? caught.message
                    : (await getTranslations("drive"))("errors.ownerOnly")
        };
    }
    if (await revokeInvite(connectionId, inviteId)) {
        await recordAudit({
            actorId: userId,
            action: "drive.share.invite.revoke",
            targetType: "connection",
            targetId: connectionId,
            ...(await auditOrg(connectionId)),
            metadata: { inviteId }
        });
        return {};
    }
    // Gone already is what was asked for; accepted meanwhile is not.
    return (await inviteClaimed(connectionId, inviteId))
        ? { error: (await getTranslations("drive"))("peopleShare.alreadyAccepted") }
        : {};
}

/** Take a share back. */
export async function stopSharingAction(
    connectionId: string,
    grantId: string
): Promise<{ error?: string }> {
    let userId: string;
    try {
        userId = await requireOwner(connectionId);
    } catch (caught) {
        return {
            error:
                caught instanceof Error
                    ? caught.message
                    : (await getTranslations("drive"))("errors.ownerOnly")
        };
    }
    const grant = await prisma.driveAcl.findFirst({
        where: { id: grantId, connectionId },
        select: { path: true, principalType: true, principalId: true }
    });
    await stopSharing(connectionId, grantId);
    await recordAudit({
        actorId: userId,
        action: "drive.share.stop",
        targetType: "connection",
        targetId: connectionId,
        ...(await auditOrg(connectionId)),
        metadata: {
            grantId,
            ...(grant
                ? { path: grant.path, principal: `${grant.principalType}:${grant.principalId}` }
                : {})
        }
    });
    revalidatePath("/drive");
    revalidatePath("/drive/shared");
    return {};
}

/** Who currently holds one item, for the share dialog's "people with access". */
export async function listItemSharesAction(
    connectionId: string,
    path: string
): Promise<{
    people: ItemShare[];
    invites: PendingInvite[];
    context: ShareContext;
    error?: string;
}> {
    const open: ShareContext = {
        orgId: null,
        orgName: null,
        level: DEFAULT_EXTERNAL_SHARING_LEVEL
    };
    try {
        await requireOwner(connectionId);
    } catch (caught) {
        return {
            people: [],
            invites: [],
            context: open,
            error:
                caught instanceof Error
                    ? caught.message
                    : (await getTranslations("drive"))("errors.ownerOnlySee")
        };
    }
    const governor = await connectionGovernor(connectionId);
    const context: ShareContext = governor
        ? {
              orgId: governor.orgId,
              level: governor.level,
              orgName:
                  (
                      await prisma.organization.findUnique({
                          where: { id: governor.orgId },
                          select: { name: true }
                      })
                  )?.name ?? null
          }
        : open;
    const invites = await listItemInvites(connectionId, path);
    const wanted = normalizeRelPath(path);
    const grants = (await listDriveAcls(connectionId)).filter(
        (grant) => grant.path === wanted && grant.effect === "allow"
    );
    if (grants.length === 0) return { people: [], invites, context };

    const idsOf = (type: string) =>
        grants.filter((g) => g.principalType === type).map((g) => g.principalId);
    const [users, groups, orgs] = await Promise.all([
        idsOf("user").length === 0
            ? []
            : prisma.user.findMany({
                  where: { id: { in: idsOf("user") } },
                  select: { id: true, name: true }
              }),
        idsOf("group").length === 0
            ? []
            : prisma.group.findMany({
                  where: { id: { in: idsOf("group") } },
                  select: { id: true, name: true }
              }),
        idsOf("org").length === 0
            ? []
            : prisma.organization.findMany({
                  where: { id: { in: idsOf("org") } },
                  select: { id: true, name: true }
              })
    ]);
    const names = new Map<string, string>([
        ...users.map((row) => [`user:${row.id}`, row.name] as const),
        ...groups.map((row) => [`group:${row.id}`, row.name] as const),
        ...orgs.map((row) => [`org:${row.id}`, row.name] as const)
    ]);

    const principals = grants.map(
        (grant): SharePrincipal => ({
            type:
                grant.principalType === "group" || grant.principalType === "org"
                    ? grant.principalType
                    : "user",
            id: grant.principalId
        })
    );
    const blocked = await blockedAudiences(
        principals.map((principal) => ({ governor, principal }))
    );
    const people = grants.map(
        (grant, index): ItemShare => ({
            grantId: grant.id,
            type: principals[index]?.type ?? "user",
            id: grant.principalId,
            name:
                names.get(`${grant.principalType}:${grant.principalId}`) ??
                "Someone who is no longer here",
            role: shareRoleOf(grant.actions),
            expiresAt: grant.expiresAt?.toISOString() ?? null,
            blocked: (blocked[index] ?? null) !== null
        })
    );
    return { people, invites, context };
}
/** What has been shared with this account, for the Shared with me screen. */
export async function sharedWithMeAction(): Promise<SharedItem[]> {
    const user = await requireUser();
    return listSharedWithMe(user.id);
}

/** What this account has shared out. */
export async function sharedByMeAction(): Promise<SharedItem[]> {
    const user = await requireUser();
    return listSharedByMe(user.id);
}
