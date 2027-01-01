"use server";

/**
 * Admin-only user management: invites, and the changes an administrator can make
 * to somebody else's account. Every action re-checks that the caller is an
 * administrator - a server action is a public endpoint, whatever rendered it.
 *
 * The decisions themselves (who may be banned, what a limit does to open
 * sessions, when the last administrator is protected) live in the service, so
 * this file only validates input and refreshes the page.
 */

import { z } from "zod";
import { revalidatePath } from "next/cache";
import { requireAdmin } from "@/lib/session";
import { recordAudit } from "@/lib/audit-service";
import { publishAccessChange } from "@/lib/access-live";
import { setSetting } from "@/lib/setting-store";
import { getTranslations } from "@/lib/i18n/request";
import { secondPerson } from "@/lib/second-person/service";
import { setSharingPolicy } from "@/lib/sharing-policy";
import {
    accessRulesSchema,
    createInviteSchema,
    sharingPolicySchema,
    USERNAME_COOLDOWN_KEY,
    USERNAME_COOLDOWN_MAX_DAYS
} from "@polaris/core";
import { decideRecoveryRequest } from "@/lib/account-recovery-service";
import { listDeviceSessions, type DeviceSessionView } from "@/lib/device-sessions/sessions";
import { listUserSessions, type SessionView } from "@/lib/session-directory";
import {
    createInvite,
    listInvites,
    resendInvite,
    revokeInvite,
    updateInvite,
    type CreatedInvite,
    type InviteListItem
} from "@/lib/invite-service";
import type { Page } from "@/lib/pagination/cursor";
import {
    directoryQuerySchema,
    listUserDirectoryPage,
    type DirectoryQuery,
    type DirectoryUser
} from "@/lib/user-admin-service";
import {
    banUser,
    deleteUser,
    revokeDeviceSessionForUser,
    revokeSessionForUser,
    revokeUserSessions,
    setAdminAccess,
    setContactVerified,
    setUserLimits,
    setUserRole,
    unbanUser
} from "@/lib/user-admin-service";

/** Account and session ids are uuids; anything else matches nothing anyway, and
 *  is refused here rather than sent to the database. */
const idSchema = z.string().uuid();

export async function createInviteAction(
    input: unknown
): Promise<CreatedInvite & { error?: string }> {
    const admin = await requireAdmin();
    const parsed = createInviteSchema.safeParse(input);
    if (!parsed.success) {
        const t = await getTranslations("admin");
        return { id: "", error: parsed.error.issues[0]?.message ?? t("users.errors.invalidInput") };
    }

    const created = await createInvite(admin.id, parsed.data);
    // A refused invite created nothing, so there is nothing to record and nothing
    // to refresh - only a reason to hand back.
    if (created.error) return created;
    await recordAudit({
        actorId: admin.id,
        action: "invite.create",
        targetType: "invite",
        targetId: created.id,
        metadata: {
            email: parsed.data.email,
            role: parsed.data.role,
            method: parsed.data.method,
            restricted:
                parsed.data.groupIds.length > 0 ||
                parsed.data.allowedCidrs.length > 0 ||
                parsed.data.allowedCountries.length > 0 ||
                parsed.data.allowedContinents.length > 0
        }
    });
    revalidatePath("/admin/users");
    return created;
}

/**
 * Let somebody back into their account, or refuse to. Approving grants nothing on
 * its own - it lets the person holding the ticket choose their own password, so
 * an administrator never learns what they picked.
 */
export async function decideRecoveryRequestAction(
    id: string,
    approve: boolean
): Promise<{ error?: string }> {
    const admin = await requireAdmin();
    const result = await decideRecoveryRequest(admin.id, String(id), approve === true);
    revalidatePath("/admin/users");
    return result;
}

export async function revokeInviteAction(id: string): Promise<void> {
    const admin = await requireAdmin();
    await revokeInvite(id);
    await recordAudit({
        actorId: admin.id,
        action: "invite.revoke",
        targetType: "invite",
        targetId: id
    });
    revalidatePath("/admin/users");
}

const inviteChangeSchema = z
    .object({
        id: z.string().uuid(),
        role: z.string().trim().min(1).max(100).optional(),
        extend: z.boolean().optional()
    })
    .refine((change) => change.role !== undefined || change.extend === true);

/** Change a pending invitation's role, or give it another week. */
export async function updateInviteAction(input: unknown): Promise<{ error?: string }> {
    const admin = await requireAdmin();
    const parsed = inviteChangeSchema.safeParse(input);
    if (!parsed.success)
        return { error: (await getTranslations("admin"))("users.invites.changeFailed") };
    const { id, ...change } = parsed.data;
    const result = await updateInvite(id, change);
    if (result.error) return result;
    await recordAudit({
        actorId: admin.id,
        action: "invite.update",
        targetType: "invite",
        targetId: id,
        metadata: change
    });
    revalidatePath("/admin/users");
    return {};
}

/** Pending invitations whose email contains the search, for a list longer than the screen holds. */
export async function searchInvitesAction(query: unknown): Promise<InviteListItem[]> {
    await requireAdmin();
    const parsed = z.string().trim().min(1).max(320).safeParse(query);
    if (!parsed.success) return [];
    return listInvites(parsed.data);
}

/** Email a pending invitation again, under a new link. */
export async function resendInviteAction(
    id: unknown
): Promise<{ error?: string; sendError?: string }> {
    const admin = await requireAdmin();
    const parsed = z.string().uuid().safeParse(id);
    if (!parsed.success)
        return { error: (await getTranslations("admin"))("users.invites.changeFailed") };
    const result = await resendInvite(parsed.data);
    if (result.error) return { error: result.error };
    await recordAudit({
        actorId: admin.id,
        action: "invite.resend",
        targetType: "invite",
        targetId: parsed.data
    });
    revalidatePath("/admin/users");
    return result.sendError ? { sendError: result.sendError } : {};
}

/**
 * Shut an account, for a while or for good.
 *
 * The length is what makes it a suspension: with one, the account comes back on
 * its own, which is the outcome an administrator nearly always means and used to
 * have to remember to perform by hand a week later.
 */
export async function banUserAction(
    userId: string,
    reason: string,
    minutes?: number
): Promise<{ error?: string }> {
    const admin = await requireAdmin();
    const result = await banUser(admin.id, userId, reason, minutes);
    if (!result.error) publishAccessChange({ userIds: [userId] });
    revalidatePath("/admin/users");
    return result;
}

export async function unbanUserAction(userId: string): Promise<{ error?: string }> {
    const admin = await requireAdmin();
    const result = await unbanUser(admin.id, userId);
    if (!result.error) publishAccessChange({ userIds: [userId] });
    revalidatePath("/admin/users");
    return result;
}

/** Why this waits for a second administrator, or null when it may be made now. An
 *  administrator's own account is refused by the service itself, whoever approves. */
async function heldFor(
    admin: Awaited<ReturnType<typeof requireAdmin>>,
    kind: "user.promote" | "user.demote" | "user.delete",
    userId: string
): Promise<{ error?: string } | null> {
    if (userId === admin.id || !idSchema.safeParse(userId).success) return null;
    return secondPerson(admin, kind, { userId });
}

export async function setAdminAccessAction(
    userId: string,
    isAdmin: boolean
): Promise<{ error?: string }> {
    const admin = await requireAdmin();
    const held = await heldFor(
        admin,
        isAdmin === true ? "user.promote" : "user.demote",
        userId
    );
    if (held) return held;
    const result = await setAdminAccess(admin.id, userId, isAdmin);
    // An administrator reaches every app there is, so this is the largest change
    // to a switcher there can be - and the person it happens to is looking at
    // the old one until they are told. See `access-live`.
    if (!result.error) publishAccessChange({ userIds: [userId] });
    revalidatePath("/admin/users");
    return result;
}

export async function setContactVerifiedAction(
    userId: string,
    what: "email" | "phone",
    verified: boolean
): Promise<{ error?: string }> {
    const admin = await requireAdmin();
    const result = await setContactVerified(admin.id, userId, what, verified);
    revalidatePath("/admin/users");
    return result;
}

export async function setUserRoleAction(userId: string, role: string): Promise<{ error?: string }> {
    const admin = await requireAdmin();
    // Roles are rows, not a fixed list: the service settles whether this one
    // exists rather than a copy of the names kept here.
    const result = await setUserRole(admin.id, userId, String(role));
    // Their sessions stay open on purpose, which is exactly why their screens
    // have to be told: the apps this role reaches are decided on the server and
    // drawn once. See `access-live`.
    if (!result.error) publishAccessChange({ userIds: [userId] });
    revalidatePath("/admin/users");
    return result;
}

export async function setUserLimitsAction(
    userId: string,
    input: unknown
): Promise<{ error?: string }> {
    const admin = await requireAdmin();
    const parsed = accessRulesSchema.safeParse(input);
    if (!parsed.success) {
        const t = await getTranslations("admin");
        return { error: parsed.error.issues[0]?.message ?? t("users.errors.invalidRules") };
    }
    const result = await setUserLimits(admin.id, userId, parsed.data);
    revalidatePath("/admin/users");
    return result;
}

export async function revokeUserSessionsAction(userId: string): Promise<{ error?: string }> {
    const admin = await requireAdmin();
    const result = await revokeUserSessions(admin.id, userId);
    revalidatePath("/admin/users");
    return result;
}

/**
 * Every session an account holds. Read when the dialog opens rather than with
 * the directory: most rows are never expanded, and the list is the one part of a
 * person's record that changes while you are looking at it.
 *
 * The caller's own session is the one flagged as current, which only ever
 * matches when the account being read is the caller's own - and there it is the
 * row an administrator must not sign out by mistake.
 */
export async function userSessionsAction(
    userId: unknown
): Promise<{ sessions?: SessionView[]; deviceSessions?: DeviceSessionView[]; error?: string }> {
    const admin = await requireAdmin();
    const parsed = idSchema.safeParse(userId);
    if (!parsed.success)
        return { error: (await getTranslations("admin"))("users.errors.unknownAccount") };
    // The command-line sign-ins as well: each is this account signed in from a
    // terminal, and ending one is the same safety valve as ending a session.
    const [sessions, deviceSessions] = await Promise.all([
        listUserSessions(parsed.data, admin.sessionId),
        listDeviceSessions(parsed.data)
    ]);
    return { sessions, deviceSessions };
}

/** End one session of somebody else's without ending the rest. */
export async function revokeUserSessionAction(
    userId: unknown,
    sessionId: unknown
): Promise<{ error?: string }> {
    const admin = await requireAdmin();
    const target = idSchema.safeParse(userId);
    const session = idSchema.safeParse(sessionId);
    if (!target.success || !session.success) {
        return { error: (await getTranslations("admin"))("users.errors.unknownSession") };
    }
    const result = await revokeSessionForUser(admin.id, target.data, session.data);
    revalidatePath("/admin/users");
    return result;
}

/** End one of somebody's command-line sign-ins without ending the rest. */
export async function revokeUserDeviceSessionAction(
    userId: unknown,
    keyId: unknown
): Promise<{ error?: string }> {
    const admin = await requireAdmin();
    const target = idSchema.safeParse(userId);
    const key = idSchema.safeParse(keyId);
    if (!target.success || !key.success) {
        return { error: (await getTranslations("admin"))("users.errors.unknownSession") };
    }
    const result = await revokeDeviceSessionForUser(admin.id, target.data, key.data);
    revalidatePath("/admin/users");
    return result;
}

export async function deleteUserAction(userId: string): Promise<{ error?: string }> {
    const admin = await requireAdmin();
    const held = await heldFor(admin, "user.delete", userId);
    if (held) return held;
    const result = await deleteUser(admin.id, userId);
    revalidatePath("/admin/users");
    return result;
}

/** Who, besides an administrator, may bring somebody in. */
/**
 * How long an account waits between handle changes.
 *
 * On this page because it is a rule about accounts rather than about security:
 * nothing here decides who gets in, only how often somebody may change the name
 * everyone else finds them by. Zero is a real answer and means no wait at all.
 */
export async function setUsernameCooldownAction(days: unknown): Promise<{ error?: string }> {
    const admin = await requireAdmin();
    const t = await getTranslations("admin");
    const parsed = z
        .number()
        .int(t("users.errors.wholeDays"))
        .min(0, t("users.errors.zeroForNoWait"))
        .max(
            USERNAME_COOLDOWN_MAX_DAYS,
            t("users.errors.tooLong", { max: USERNAME_COOLDOWN_MAX_DAYS })
        )
        .safeParse(days);
    if (!parsed.success)
        return { error: parsed.error.issues[0]?.message ?? t("users.errors.checkDays") };

    await setSetting(USERNAME_COOLDOWN_KEY, String(parsed.data));
    await recordAudit({
        actorId: admin.id,
        action: "settings.username-cooldown",
        targetType: "setting",
        targetId: USERNAME_COOLDOWN_KEY,
        metadata: { days: parsed.data }
    });
    revalidatePath("/admin/users");
    return {};
}

export async function setSharingPolicyAction(input: unknown): Promise<{ error?: string }> {
    const admin = await requireAdmin();
    const parsed = sharingPolicySchema.safeParse(input);
    if (!parsed.success) {
        const t = await getTranslations("admin");
        return { error: parsed.error.issues[0]?.message ?? t("users.errors.checkSettings") };
    }
    await setSharingPolicy(parsed.data);
    await recordAudit({
        actorId: admin.id,
        action: "settings.sharing",
        targetType: "setting",
        targetId: "sharing.policy",
        metadata: { delegated: parsed.data.delegated, inviteRole: parsed.data.inviteRole }
    });
    revalidatePath("/admin/users");
    return {};
}

/**
 * A page of the people directory, narrowed by the cut and the search the list is
 * showing. What the list asks for as somebody scrolls towards its end, and again
 * from the top whenever the cut or the search changes.
 */
export async function listUserDirectoryAction(
    input: DirectoryQuery
): Promise<Page<DirectoryUser> | { error: string }> {
    await requireAdmin();
    const parsed = directoryQuerySchema.safeParse(input);
    if (!parsed.success)
        return { error: (await getTranslations("admin"))("users.directory.loadFailed") };
    try {
        return await listUserDirectoryPage(parsed.data);
    } catch (caught) {
        console.error("[users] directory page failed", caught);
        return { error: (await getTranslations("admin"))("users.directory.loadFailed") };
    }
}
