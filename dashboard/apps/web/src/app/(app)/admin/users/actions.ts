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
import { setSharingPolicy } from "@/lib/sharing-policy";
import {
    accessRulesSchema,
    createPresetInviteSchema,
    editInviteSchema,
    isEmptyPreset,
    listedPermissions,
    permissionMeta,
    PRESET_PROFILE_FIELDS,
    roleNameField,
    type InvitePreset,
    type Permission,
    sharingPolicySchema,
    USERNAME_COOLDOWN_KEY,
    USERNAME_COOLDOWN_MAX_DAYS
} from "@polaris/core";
import { decideRecoveryRequest } from "@/lib/account-recovery-service";
import { listDeviceSessions, type DeviceSessionView } from "@/lib/device-sessions/sessions";
import { listUserSessions, type SessionView } from "@/lib/session-directory";
import { createInvite, editInvite, revokeInvite, type CreatedInvite } from "@/lib/invite-service";
import { prisma } from "@polaris/db";
import { roleGrants } from "@/lib/role-service";
import { installedPermissionApps } from "@/lib/permission-presence";
import { findShareableThings, type ShareableThing } from "@/lib/access/thing-search";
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
    const parsed = createPresetInviteSchema.safeParse(input);
    if (!parsed.success) {
        const t = await getTranslations("admin");
        return { id: "", error: parsed.error.issues[0]?.message ?? t("users.errors.invalidInput") };
    }

    const created = await createInvite(admin.id, parsed.data, { inviter: admin });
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
                parsed.data.allowedContinents.length > 0,
            ...presetAudit(parsed.data.preset)
        }
    });
    revalidatePath("/admin/users");
    return created;
}

/** What a preset sets up, as the record keeps it: what kind and how much. */
function presetAudit(preset: InvitePreset | undefined): Record<string, unknown> {
    if (!preset || isEmptyPreset(preset)) return {};
    return {
        prefilled: PRESET_PROFILE_FIELDS.filter((field) =>
            field === "email" ? preset.profile.email?.locked === false : preset.profile[field] !== undefined
        ),
        presetPermissions: preset.permissions.length,
        presetGrants: preset.grants.length
    };
}

/**
 * Change an invite nobody has accepted yet: the role and what it sets up. The
 * link stays the same, so whoever already has it accepts the new version.
 */
export async function editInviteAction(id: string, input: unknown): Promise<{ error?: string }> {
    const admin = await requireAdmin();
    const t = await getTranslations("admin");
    const ids = idSchema.safeParse(id);
    const parsed = editInviteSchema.safeParse(input);
    if (!ids.success || !parsed.success) {
        return { error: parsed.error?.issues[0]?.message ?? t("users.errors.invalidInput") };
    }
    const edited = await editInvite(admin, ids.data, parsed.data);
    if (edited.error) return edited;
    await recordAudit({
        actorId: admin.id,
        action: "invite.edit",
        targetType: "invite",
        targetId: ids.data,
        metadata: { role: parsed.data.role, ...presetAudit(parsed.data.preset) }
    });
    revalidatePath("/admin/users");
    return {};
}

/** One capability as the invite dialog lists it: what the chosen role says. */
export interface InviteCapability {
    readonly permission: Permission;
    readonly area: string;
    readonly inherited: boolean;
}

/** Every capability this Polaris lists and whether a role carries it, so the
 *  invite dialog can say what switching one on or off changes. */
export async function inviteCapabilitiesAction(
    role: string
): Promise<{ capabilities?: InviteCapability[]; error?: string }> {
    await requireAdmin();
    const t = await getTranslations("admin");
    const parsed = roleNameField.safeParse(role);
    if (!parsed.success) return { error: t("users.errors.invalidInput") };
    const [row, installed] = await Promise.all([
        prisma.role.findUnique({ where: { name: parsed.data }, select: { permissions: true } }),
        installedPermissionApps()
    ]);
    const held = roleGrants(row?.permissions ?? "[]");
    return {
        capabilities: listedPermissions(installed).map((permission) => ({
            permission,
            area: permissionMeta(permission).area,
            inherited: held.wildcard || held.permissions.includes(permission)
        }))
    };
}

/** Things no organization owns that this administrator may hand to the person
 *  an invite is for, found by name. */
export async function findInviteThingsAction(query: string): Promise<{ things?: ShareableThing[]; error?: string }> {
    const admin = await requireAdmin();
    const parsed = z.string().trim().max(100).safeParse(query);
    if (!parsed.success) return { things: [] };
    if (parsed.data.length < 2) return { things: [] };
    try {
        return { things: await findShareableThings(admin, null, parsed.data) };
    } catch (caught) {
        console.error(caught);
        return { error: (await getTranslations("admin"))("usersInvite.preset.thingsFailed") };
    }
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

export async function setAdminAccessAction(
    userId: string,
    isAdmin: boolean
): Promise<{ error?: string }> {
    const admin = await requireAdmin();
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
