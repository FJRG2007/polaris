/**
 * What an invitation sets up, checked when it is written and applied when it is
 * accepted - for both kinds: the instance sign-up link and the organization
 * invitation.
 *
 * Checked twice, deliberately. When the inviter saves it, every grant has to be
 * something they may share and every permission something they may hand out,
 * so the screen can refuse while they can still act on it. When it is
 * accepted, days later, it is narrowed again to what they still hold: an
 * invitation must never be a way to pass on reach somebody has since lost. The
 * narrowing never fails the accept - something taken away in between is simply
 * not handed over.
 *
 * The writes take a transaction from the caller, so the account, the role, the
 * membership and everything here land together or not at all.
 */

import * as core from "@polaris/core";
import type { SessionUser } from "@/lib/session";
import { prisma, type Prisma } from "@polaris/db";
import { GrantError, writeGrants } from "@/lib/access/grants";

type Tx = Prisma.TransactionClient;

/**
 * How long the transaction that applies an accepted invitation may run. Each
 * shared thing is a few reads and a write, and an invitation can carry dozens
 * of them; the client's five-second default is sized for a single write.
 */
export const PRESET_TRANSACTION = { timeout: 20_000 } as const;

/** The invitation's inviter as the share checks take them, or null when the
 *  account is gone - in which case nothing they promised is handed over. */
async function inviterSession(inviterId: string): Promise<SessionUser | null> {
    const found = await prisma.user.findUnique({
        where: { id: inviterId },
        select: { id: true, email: true, name: true, isAdmin: true }
    });
    return found ? { ...found, sessionId: "" } : null;
}

/** Whether this subject can be handed to one person as this capability at all. */
function grantShape(grant: core.PresetGrant): grant is core.PresetGrant & { subject: core.GrantSubject } {
    return (
        core.isGrantSubject(grant.subject) &&
        core.subjectPrincipals(grant.subject).includes("user") &&
        core.grantCapabilities(grant.subject).includes(grant.capability)
    );
}

/** Whether the inviter may share this thing now - the same check every share
 *  dialog runs. */
async function mayShare(inviter: SessionUser, grant: core.PresetGrant & { subject: core.GrantSubject }): Promise<boolean> {
    const { requireMayShare } = await import("@/lib/access/sharing-service");
    return requireMayShare(inviter, grant.subject, grant.subjectId).then(
        () => true,
        () => false
    );
}

/**
 * Why a preset cannot be saved, or null when it can.
 *
 * `orgId` is the organization an invitation is sent from: what it hands out
 * has to be that organization's, as on a member's own sheet.
 */
export async function presetRefusal(
    inviter: SessionUser,
    preset: core.InvitePreset,
    scope: { orgId: string | null }
): Promise<string | null> {
    if (preset.permissions.length > 0 && !inviter.isAdmin) {
        return "Only an administrator can set what an account may do";
    }
    const username = preset.profile.username?.value;
    if (username && (await prisma.user.findUnique({ where: { username }, select: { id: true } }))) {
        return "That username is already taken";
    }
    for (const grant of preset.grants) {
        const what = grant.name || "that";
        if (!grantShape(grant)) return `${what} cannot be shared that way`;
        if (!(await mayShare(inviter, grant))) return `You cannot share ${what}`;
        if (scope.orgId) {
            const { subjectOrg } = await import("@/lib/access/sharing-service");
            if ((await subjectOrg(grant.subject, grant.subjectId))?.id !== scope.orgId) {
                return `${what} does not belong to this organization`;
            }
        }
    }
    return null;
}

/** What a preset still sets up once it is accepted, narrowed to what its
 *  inviter holds now. */
export interface ResolvedPreset {
    readonly permissions: readonly { permission: string; effect: core.OrgOverrideEffect }[];
    readonly orgPermissions: readonly { permission: string; effect: core.OrgOverrideEffect }[];
    readonly grants: readonly core.PresetGrant[];
}

export const NOTHING_PRESET: ResolvedPreset = { permissions: [], orgPermissions: [], grants: [] };

/**
 * Narrow a preset to what its inviter may still hand out.
 *
 * Instance permissions need the inviter to still be an administrator. An
 * organization permission switched on has to be within the inviter's own reach
 * in that organization, as a role they hand out does; one switched off only
 * narrows and is always kept. A grant needs the inviter to still be allowed to
 * share the thing.
 */
export async function resolvePreset(
    preset: core.InvitePreset | null,
    inviterId: string,
    orgId: string | null
): Promise<ResolvedPreset> {
    if (!preset || core.isEmptyPreset(preset)) return NOTHING_PRESET;
    const inviter = await inviterSession(inviterId);
    if (!inviter) return NOTHING_PRESET;

    const permissions = inviter.isAdmin ? preset.permissions : [];

    let orgPermissions: ResolvedPreset["orgPermissions"] = [];
    if (orgId && preset.orgPermissions.length > 0) {
        const { resolveOrgAccess } = await import("@/lib/orgs/org-service");
        const access = await resolveOrgAccess(inviter, orgId);
        orgPermissions = preset.orgPermissions.filter(
            (one) =>
                one.effect === "deny" ||
                (access !== null &&
                    (access.isOwner || core.hasOrgPermission(access.permissions, one.permission as core.OrgPermission)))
        );
    }

    const grants: core.PresetGrant[] = [];
    for (const grant of preset.grants) {
        if (grantShape(grant) && (await mayShare(inviter, grant))) grants.push(grant);
    }
    return { permissions, orgPermissions, grants };
}

/** Write the instance permissions a preset switches on or off for a new account. */
export async function writePresetPermissions(
    tx: Tx,
    userId: string,
    permissions: ResolvedPreset["permissions"],
    setById: string
): Promise<void> {
    if (permissions.length === 0) return;
    await tx.userPermission.createMany({
        data: permissions.map((one) => ({ userId, permission: one.permission, effect: one.effect, setById })),
        skipDuplicates: true
    });
}

/** Write the organization permissions a preset switches on or off for a new
 *  membership. */
export async function writePresetOrgPermissions(
    tx: Tx,
    memberId: string,
    permissions: ResolvedPreset["orgPermissions"],
    setById: string
): Promise<void> {
    if (permissions.length === 0) return;
    await tx.orgMemberPermission.createMany({
        data: permissions.map((one) => ({ memberId, permission: one.permission, effect: one.effect, setById })),
        skipDuplicates: true
    });
}

/**
 * Hand the account each thing the preset names, as the share dialog would.
 *
 * Something it already holds a share of is left as it is - an outside
 * collaborator joining keeps the share they had. A share the thing itself
 * refuses (it holds as many as it can) is skipped rather than failing the
 * whole accept: that refusal is decided before anything is written, so the
 * transaction is unaffected, and an invitation that can never be accepted
 * because one space filled up would help nobody. Anything else fails the
 * transaction, which is the point of it.
 */
export async function writePresetGrants(
    tx: Tx,
    userId: string,
    grants: ResolvedPreset["grants"],
    grantedById: string
): Promise<void> {
    for (const grant of grants) {
        const held = await tx.accessGrant.findFirst({
            where: { subjectType: grant.subject, subjectId: grant.subjectId, principalType: "user", principalId: userId },
            select: { id: true }
        });
        if (held) continue;
        const input = core.accessGrantSchema.parse({
            principalType: "user",
            principalId: userId,
            capability: grant.capability
        });
        try {
            await writeGrants(grant.subject as core.GrantSubject, grant.subjectId, [input], grantedById, [], tx);
        } catch (caught) {
            if (!(caught instanceof GrantError)) throw caught;
            console.warn(`polaris: an invitation could not share ${grant.subject} ${grant.subjectId}: ${caught.message}`);
        }
    }
}
