"use server";

/**
 * Drive access-control server actions: managing per-path ACL grants and access
 * locks on a connection, plus unlocking a gated path. Granting access and setting
 * locks are ownership-level operations, so they require the caller to own the
 * connection (or be an admin) - a grantee with a plain read/write ACL cannot
 * re-grant or re-lock. Unlocking only needs the presented password and is rate
 * limited per user and lock so it cannot be brute-forced.
 */

import { z } from "zod";
import { getTranslations } from "@/lib/i18n/request";
import { prisma } from "@polaris/db";
import { cookies } from "next/headers";
import { loadEnv } from "@polaris/config";
import { revalidatePath } from "next/cache";
import { requireUser } from "@/lib/session";
import { recordAudit } from "@/lib/audit-service";
import { sharingRefusal } from "@/lib/external-sharing-message";
import { rateLimit, resetRateLimit } from "@/lib/rate-limit-service";
import type { AccessPrincipal, AccessSettings } from "./access-types";
import { authorizeDrive, canManageDriveConnection } from "@/lib/drive-authz";
import {
    DRIVE_ACTIONS,
    normalizeRelPath,
    type DriveAction,
    type DrivePrincipalType
} from "@polaris/core";
import { listDriveAcls, removeDriveAcl, setDriveAcl } from "@/lib/drive-acl-service";
import {
    createLock,
    listLocks,
    lockUnlockCookie,
    removeLock,
    signLockUnlock,
    verifyLockPassword
} from "@/lib/access-lock-service";

/** Ensure the caller runs the connection's own rules - its owner, an admin, or
 *  somebody the organization it belongs to has given its Drive to. Returns the
 *  user id. */
async function requireConnectionManager(connectionId: string): Promise<string> {
    const user = await requireUser();
    if (!(await canManageDriveConnection(user.id, user.isAdmin, connectionId))) {
        throw new Error("You do not manage this connection");
    }
    return user.id;
}

/**
 * Load the ACLs, locks, and the names of whoever already holds a grant.
 *
 * It used to return every account on the instance, so the dialog could offer
 * them in a dropdown. That was a user directory: harmless while only somebody
 * who had connected a NAS could open this, and no longer so now that everybody
 * owns their own drive and can. Who may be OFFERED is a search
 * (`findSharePeopleAction`), which answers nothing to an empty box and leaves
 * out anybody who has taken themselves out of being found. What comes back here
 * is only the principals this connection's own rules already name - which
 * whoever manages it can see anyway, and without which the list of rules would
 * read as a column of ids.
 */
export async function getAccessSettingsAction(connectionId: string): Promise<AccessSettings> {
    await requireConnectionManager(connectionId);
    const [acls, locks] = await Promise.all([listDriveAcls(connectionId), listLocks(connectionId)]);

    const userIds = acls
        .filter((acl) => acl.principalType === "user")
        .map((acl) => acl.principalId);
    const groupIds = acls
        .filter((acl) => acl.principalType === "group")
        .map((acl) => acl.principalId);
    const orgIds = acls.filter((acl) => acl.principalType === "org").map((acl) => acl.principalId);
    const [users, groups, orgs] = await Promise.all([
        userIds.length === 0
            ? []
            : prisma.user.findMany({
                  where: { id: { in: userIds } },
                  select: { id: true, name: true, username: true }
              }),
        groupIds.length === 0
            ? []
            : prisma.group.findMany({
                  where: { id: { in: groupIds } },
                  select: { id: true, name: true }
              }),
        orgIds.length === 0
            ? []
            : prisma.organization.findMany({
                  where: { id: { in: orgIds } },
                  select: { id: true, name: true }
              })
    ]);
    const principals: AccessPrincipal[] = [
        ...orgs.map((org) => ({ type: "org" as const, id: org.id, label: org.name })),
        ...groups.map((group) => ({ type: "group" as const, id: group.id, label: group.name })),
        // The handle under the name rather than the address: whoever manages a
        // connection is not owed the address of everybody on the instance, and
        // the handle tells two people with one name apart just as well.
        ...users.map((user) => ({
            type: "user" as const,
            id: user.id,
            label: user.name,
            sublabel: user.username ? `@${user.username}` : ""
        }))
    ];
    return { acls, locks, principals };
}

/** Create or replace an ACL grant on a path. Owner/admin only. */
export async function setDriveAclAction(input: {
    connectionId: string;
    path: string;
    principalType: DrivePrincipalType;
    principalId: string;
    actions: DriveAction[];
    effect: "allow" | "deny";
}): Promise<{ error?: string }> {
    const userId = await requireConnectionManager(input.connectionId);
    const actions = input.actions.filter((action) =>
        (DRIVE_ACTIONS as readonly string[]).includes(action)
    );
    if (actions.length === 0)
        return { error: (await getTranslations("drive"))("access.errors.noAction") };
    if (!input.principalId)
        return { error: (await getTranslations("drive"))("access.errors.noPrincipal") };
    try {
        await setDriveAcl({ ...input, actions, createdById: userId });
    } catch (caught) {
        const refusal = await sharingRefusal(caught);
        if (refusal) return { error: refusal };
        return {
            error:
                caught instanceof Error
                    ? caught.message
                    : (await getTranslations("drive"))("access.errors.saveFailed")
        };
    }
    await recordAudit({
        actorId: userId,
        action: "drive.acl.set",
        targetType: "connection",
        targetId: input.connectionId,
        metadata: {
            path: normalizeRelPath(input.path),
            principal: `${input.principalType}:${input.principalId}`
        }
    });
    revalidatePath("/drive");
    return {};
}

/** Remove an ACL grant. Owner/admin only. */
export async function removeDriveAclAction(connectionId: string, aclId: string): Promise<void> {
    const userId = await requireConnectionManager(connectionId);
    await removeDriveAcl(connectionId, aclId);
    await recordAudit({
        actorId: userId,
        action: "drive.acl.remove",
        targetType: "connection",
        targetId: connectionId,
        metadata: { aclId }
    });
    revalidatePath("/drive");
}

/** Put a password lock on a path (or replace an existing one). Owner/admin only. */
export async function lockPathAction(
    connectionId: string,
    path: string,
    password: string
): Promise<{ error?: string }> {
    const userId = await requireConnectionManager(connectionId);
    if (!password || password.length < 4)
        return { error: (await getTranslations("drive"))("access.errors.shortPassword") };
    try {
        await createLock(connectionId, path, password, userId);
    } catch (caught) {
        return {
            error:
                caught instanceof Error
                    ? caught.message
                    : (await getTranslations("drive"))("access.errors.lockFailed")
        };
    }
    await recordAudit({
        actorId: userId,
        action: "drive.lock.set",
        targetType: "connection",
        targetId: connectionId,
        metadata: { path: normalizeRelPath(path) }
    });
    revalidatePath("/drive");
    return {};
}

/** Remove a lock outright. Owner/admin only (no password needed to remove). */
export async function removeLockAction(connectionId: string, lockId: string): Promise<void> {
    const userId = await requireConnectionManager(connectionId);
    await removeLock(connectionId, lockId);
    await recordAudit({
        actorId: userId,
        action: "drive.lock.remove",
        targetType: "connection",
        targetId: connectionId,
        metadata: { lockId }
    });
    revalidatePath("/drive");
}

/**
 * Unlock a gated path for this session by presenting its password. Any user who
 * can otherwise reach the connection may try; attempts are rate limited per user
 * and lock. On success a signed, session-scoped cookie records the unlock.
 */
export async function unlockPathAction(
    connectionId: string,
    lockId: string,
    password: string
): Promise<{ error?: string }> {
    const user = await requireUser();
    // The user must be able to reach the connection at all, ignoring the lock itself.
    try {
        await authorizeDrive(user.id, connectionId, "", "read", { skipLock: true });
    } catch {
        return { error: (await getTranslations("drive"))("access.errors.noAccess") };
    }

    // One spelling per lock, so the limit below is one bucket per lock: the
    // database reads the same id in upper case or without its dashes, and each of
    // those spellings would otherwise be a fresh ten tries at the password.
    const parsed = z.string().uuid().safeParse(lockId);
    if (!parsed.success)
        return { error: (await getTranslations("drive"))("access.errors.wrongPassword") };
    lockId = parsed.data.toLowerCase();

    const limitKey = `lock-unlock:${lockId}:${user.id}`;
    if (!(await rateLimit(limitKey, 10, 15 * 60 * 1000)).ok) {
        return { error: (await getTranslations("drive"))("access.errors.tooMany") };
    }
    const passwordHash = await verifyLockPassword(lockId, password);
    if (!passwordHash) {
        return { error: (await getTranslations("drive"))("access.errors.wrongPassword") };
    }
    await resetRateLimit(limitKey);

    const env = loadEnv();
    const store = await cookies();
    const unlock = signLockUnlock({ id: lockId, passwordHash }, user.id, env.POLARIS_AUTH_SECRET);
    store.set(lockUnlockCookie(lockId), unlock, {
        httpOnly: true,
        sameSite: "lax",
        secure: env.POLARIS_SECURE_COOKIES,
        path: "/",
        maxAge: 60 * 60 * 12
    });
    revalidatePath("/drive");
    return {};
}
