"use server";

/**
 * Every write an organization or one of its teams takes.
 *
 * Same three steps as the rest of the dashboard, in the same order: establish
 * who is asking, establish what they may do in this organization, then validate
 * the payload against the shared schema before it reaches the service. The
 * client's copy of that schema is what shows errors as somebody types; this one
 * is what makes them true.
 *
 * Errors come back as `{ error }` rather than thrown, because a rejected server
 * action inside a transition escalates to the nearest error boundary and would
 * replace the whole screen over one refused write.
 */

import { z } from "zod";
import * as core from "@polaris/core";
import { revalidatePath } from "next/cache";
import { requireUser } from "@/lib/session";
import { anyStepUpProofSchema, proveStepUp } from "@/lib/step-up";
import { stepUpRefusal } from "@/lib/step-up-gate";
import * as orgs from "@/lib/orgs/org-service";
import * as roles from "@/lib/orgs/role-service";
import { recordAudit } from "@/lib/audit-service";
import { orgChatOffered } from "@/lib/chat/isolation";
import { sealedChatServed } from "@/lib/chat/e2ee/flag";
import { INACTIVE_DEVICE_DAYS, inactiveDeviceDays } from "@/lib/chat/e2ee/mls-delivery";
import { canCreateOrganization } from "@/lib/orgs/policy";
import { forgetSessionLimits, inheritedSessionLimits } from "@/lib/session-limits";
import * as invitations from "@/lib/orgs/invitation-service";
import { findInviteCandidates, type InviteCandidate } from "@/lib/orgs/invite-search";
import { rateLimit } from "@/lib/rate-limit-service";
import { writeOrgSharingLevel } from "@/lib/external-sharing";
import { getTranslations } from "@/lib/i18n/request";
import type { NamespaceKey } from "@/lib/i18n/types";
import { orgValidationMessage } from "./org-validation";
import { NameTagError, saveOrganizationTag } from "@/lib/name-tags/name-tag-service";

const ORGS_PATH = "/account/organizations";

async function actor(): Promise<orgs.OrgActor> {
    const user = await requireUser();
    return { id: user.id, isAdmin: user.isAdmin };
}

type OrgsKey = NamespaceKey<"accountOrgs">;

/** A refused write, in the words of the reader: the service's own reason when it
 *  gave one, the fallback otherwise. */
async function failure(caught: unknown, fallback: OrgsKey): Promise<{ error: string }> {
    if (caught instanceof orgs.OrgError) return { error: caught.message };
    console.error(caught);
    return { error: (await getTranslations("accountOrgs"))(fallback) };
}

/** A payload the schema refused: its first issue in the reader's language, or
 *  the fallback when it named none. */
async function invalid(message: string | undefined, fallback: OrgsKey): Promise<{ error: string }> {
    const [t, tv] = await Promise.all([
        getTranslations("accountOrgs"),
        getTranslations("validation")
    ]);
    return { error: message === undefined ? t(fallback) : orgValidationMessage(t, tv, message) };
}

/** An organization change can move what the Tasks app shows as well, since a
 *  team grant is how work is reached, so both subtrees are revalidated. */
function refresh(): void {
    revalidatePath(ORGS_PATH, "layout");
    revalidatePath("/tasks", "layout");
}

/**
 * Write one line of the organization's own history.
 *
 * `orgId` is what separates it from the actor's personal history: the same table
 * carries both, and an organization's Activity screen is exactly the entries that
 * name it. Kept to one helper so no write here can forget to stamp it - an entry
 * without the id is one the organization can never see.
 */
async function record(
    actorId: string,
    orgId: string,
    action: string,
    metadata?: Record<string, unknown>
): Promise<void> {
    await recordAudit({ actorId, orgId, action, targetType: "org", targetId: orgId, metadata });
}

// ---------------------------------------------------------------------------
// The organization itself
// ---------------------------------------------------------------------------

export async function createOrgAction(input: unknown): Promise<{ slug?: string; error?: string }> {
    const caller = await actor();
    const parsed = core.organizationSchema.safeParse(input);
    if (!parsed.success) return invalid(parsed.error.issues[0]?.message, "errors.checkDetails");
    try {
        // The instance policy is checked here rather than in the service, so the
        // one place that says "may this account start one" is also the place the
        // screen asks to decide whether to offer the button.
        const allowed = await canCreateOrganization(
            caller.isAdmin,
            await orgs.ownedOrgCount(caller.id)
        );
        if (!allowed.ok) return { error: allowed.reason };

        const id = await orgs.createOrg(caller.id, parsed.data);
        await record(caller.id, id, "org.create", { name: parsed.data.name });
        refresh();
        return { slug: parsed.data.slug };
    } catch (caught) {
        return failure(caught, "errors.createOrg");
    }
}

export async function updateOrgAction(orgId: string, input: unknown): Promise<{ error?: string }> {
    const caller = await actor();
    const parsed = core.organizationProfileSchema.safeParse(input);
    if (!parsed.success) return invalid(parsed.error.issues[0]?.message, "errors.checkDetails");
    try {
        // The name, the description and the photo are settings, not ownership:
        // whoever the organization trusted with its settings may change them.
        await orgs.requireOrgPermission(caller, orgId, "settings.manage");
        await orgs.updateOrg(orgId, parsed.data);
        await record(caller.id, orgId, "org.update", { name: parsed.data.name });
        refresh();
        return {};
    } catch (caught) {
        return failure(caught, "errors.saveOrg");
    }
}

/**
 * Whether this organization keeps its own chat.
 *
 * A setting like any other, so whoever holds the organization's settings may
 * change it - and refused outright when the instance has withdrawn the choice,
 * because a screen that cannot show the switch must not be reachable by sending
 * the write anyway.
 *
 * Turning it off hides nothing: what was said in the organization's chat is
 * folded back into the shared one, which is the whole reason it is safe to
 * change your mind about.
 */
export async function setOrgChatAction(
    orgId: string,
    isolated: unknown
): Promise<{ error?: string }> {
    const caller = await actor();
    const wanted = isolated === true;
    try {
        await orgs.requireOrgPermission(caller, orgId, "settings.manage");
        if (wanted && !(await orgChatOffered()))
            return { error: (await getTranslations("accountOrgs"))("errors.noSeparateChats") };
        await orgs.setOrgChat(orgId, wanted);
        await record(caller.id, orgId, "org.chat", { isolated: wanted });
        refresh();
        return {};
    } catch (caught) {
        return failure(caught, "errors.saveThat");
    }
}

/**
 * How far what this organization owns may be shared beyond its roster.
 *
 * The server is what enforces who may change it: `settings.manage`, the same
 * power that renames the organization, checked here and not only by the screen
 * that offers the card. Nothing existing is rewritten - the level is read live on
 * every access, so a tighter one stops what it no longer allows on the next
 * request and a looser one brings the same shares back.
 */
export async function setOrgExternalSharingAction(
    orgId: string,
    level: unknown
): Promise<{ error?: string }> {
    const caller = await actor();
    const parsed = core.setExternalSharingSchema.safeParse({ orgId, level });
    if (!parsed.success)
        return { error: (await getTranslations("accountOrgs"))("errors.saveThat") };
    try {
        await orgs.requireOrgPermission(caller, orgId, "settings.manage");
        const { previous } = await writeOrgSharingLevel(orgId, parsed.data.level);
        if (previous !== parsed.data.level) {
            await record(caller.id, orgId, "org.sharing.level", {
                from: previous,
                to: parsed.data.level
            });
        }
        refresh();
        revalidatePath("/drive", "layout");
        return {};
    } catch (caught) {
        return failure(caught, "errors.saveThat");
    }
}

/**
 * How long a sealed-chat device of anybody here may go unused before it leaves
 * their conversations (docs/chat-e2ee-mls.md, "Device hygiene"). Null hands it
 * back to the instance's limit. A setting like the chat one, so `settings.manage`
 * changes it; refused while sealed chat is not served (the screen hides the card
 * then) and for a value that is not shorter than the instance's, which an
 * organization may only tighten.
 */
export async function setOrgSealedDeviceDaysAction(
    orgId: string,
    days: unknown
): Promise<{ error?: string }> {
    const caller = await actor();
    const parsed = z
        .number()
        .int()
        .min(INACTIVE_DEVICE_DAYS.min)
        .max(INACTIVE_DEVICE_DAYS.max)
        .nullable()
        .safeParse(days);
    if (!parsed.success)
        return { error: (await getTranslations("accountOrgs"))("errors.saveThat") };
    try {
        await orgs.requireOrgPermission(caller, orgId, "settings.manage");
        if (!(await sealedChatServed()))
            return { error: (await getTranslations("accountOrgs"))("errors.sealedChatOff") };
        if (parsed.data !== null && parsed.data >= (await inactiveDeviceDays()))
            return {
                error: (await getTranslations("accountOrgs"))("errors.sealedDevicesNotShorter")
            };
        await orgs.setOrgSealedDeviceDays(orgId, parsed.data);
        await record(caller.id, orgId, "org.sealed-device-days", { days: parsed.data });
        refresh();
        return {};
    } catch (caught) {
        return failure(caught, "errors.saveThat");
    }
}

/**
 * The organization's session limits and new-device rule for its members. Within
 * the instance's, never past it; loosening the organization's own asks for a
 * fresh proof. Never binds an instance administrator (core
 * `sessionLimitLayersFor`), so no organization can lock out who runs Polaris.
 */
export async function setOrgSessionLimitsAction(
    orgId: string,
    input: unknown
): Promise<{ error?: string; ok?: string; stepUp?: boolean }> {
    const user = await requireUser();
    const caller = { id: user.id, isAdmin: user.isAdmin };
    const t = await getTranslations("components");
    const parsedId = z.string().uuid().safeParse(orgId);
    const parsed = core.sessionLimitLayerInputSchema.safeParse(input);
    if (!parsedId.success || !parsed.success) return { error: t("sessionLimits.errors.checkForm") };
    const next = parsed.data;
    try {
        await orgs.requireOrgPermission(caller, parsedId.data, "settings.manage");
        const [inherited, previous] = await Promise.all([
            inheritedSessionLimits("organization", { userId: user.id, isAdmin: user.isAdmin }),
            orgs.orgSessionLimits(parsedId.data)
        ]);
        if (core.looserThanInherited(next, inherited).length > 0)
            return { error: t("sessionLimits.errors.looser") };
        if (JSON.stringify(previous) === JSON.stringify(next))
            return { ok: t("sessionLimits.saved") };
        const lowering = core.lowersSessionLimits(previous, next);
        if (lowering) {
            const unproved = await stepUpRefusal(user, "lower-security");
            if (unproved) return unproved;
        }
        await orgs.setOrgSessionLimits(parsedId.data, next);
        forgetSessionLimits();
        await record(user.id, parsedId.data, "org.session-limits", {
            before: previous,
            after: next,
            ...(lowering ? { lowered: true } : {})
        });
        refresh();
        return { ok: t("sessionLimits.saved") };
    } catch (caught) {
        return failure(caught, "errors.saveThat");
    }
}

/** The organization's name tag. Refusals come back as a code the screen words. */
export async function setOrgNameTagAction(
    orgId: string,
    input: unknown
): Promise<{ error?: string }> {
    const caller = await actor();
    try {
        await saveOrganizationTag(caller, orgId, input);
        await record(caller.id, orgId, "org.nameTag");
        refresh();
        revalidatePath("/u", "layout");
        return {};
    } catch (caught) {
        if (caught instanceof NameTagError) return { error: caught.code };
        if (caught instanceof orgs.OrgError) return { error: "forbidden" };
        console.error(caught);
        return { error: "invalid" };
    }
}

export async function changeOrgSlugAction(
    orgId: string,
    slug: unknown
): Promise<{ slug?: string; error?: string }> {
    const caller = await actor();
    const parsed = core.orgSlugField.safeParse(slug);
    if (!parsed.success) return invalid(parsed.error.issues[0]?.message, "errors.checkHandle");
    try {
        await orgs.requireOrgPermission(caller, orgId, "settings.manage");
        await orgs.changeOrgSlug(orgId, parsed.data);
        await record(caller.id, orgId, "org.rename", { slug: parsed.data });
        refresh();
        return { slug: parsed.data };
    } catch (caught) {
        return failure(caught, "errors.changeHandle");
    }
}

export async function transferOrgAction(
    orgId: string,
    toUserId: string
): Promise<{ error?: string; stepUp?: true }> {
    const caller = await actor();
    try {
        await orgs.requireOrgOwner(caller, orgId);
        const unproved = await stepUpRefusal(await requireUser(), "ownership-transfer");
        if (unproved) return unproved;
        await orgs.transferOrg(orgId, toUserId);
        await record(caller.id, orgId, "org.transfer", { toUserId });
        refresh();
        return {};
    } catch (caught) {
        return failure(caught, "errors.handOver");
    }
}

/**
 * End an organization.
 *
 * Two gates rather than one. The first says who may: the owner, the successor
 * they named, or an instance administrator, and no role in between. The second
 * asks that person to prove they are still themselves - this takes every space
 * and every task in the organization with it, and an open session left on a
 * borrowed laptop is not evidence that its owner wanted that.
 *
 * The proof is checked before the authorization is even looked at, so a wrong
 * code and a refused account are told apart only by somebody who already passed
 * the other gate.
 */
export async function deleteOrgAction(orgId: string, proof: unknown): Promise<{ error?: string }> {
    const caller = await actor();
    const parsed = anyStepUpProofSchema.safeParse(proof);
    if (!parsed.success) return invalid(parsed.error.issues[0]?.message, "errors.confirmFirst");
    try {
        await orgs.requireOrgDeletion(caller, orgId);
        const proven = await proveStepUp(caller.id, `org-delete:${orgId}`, parsed.data);
        if (proven.error) return proven;
        const leftBehind = await orgs.deleteOrg(orgId);
        // The organization is gone, so nothing will ever read this through its
        // own screen. It stays for the instance's history, which is the one place
        // "where did Acme go" can still be answered - and the one place a folder
        // a storage would not give up is ever named, since nothing retries it.
        await record(
            caller.id,
            orgId,
            "org.delete",
            leftBehind.length > 0 ? { leftBehind } : undefined
        );
        refresh();
        return {};
    } catch (caught) {
        return failure(caught, "errors.deleteOrg");
    }
}

// ---------------------------------------------------------------------------
// Roster
// ---------------------------------------------------------------------------

/**
 * Ask somebody to join, rather than putting them on the roster.
 *
 * The identifier goes no further than the lookup it is for: whoever is invited
 * is named by the account it resolved to from here on, and the record says that
 * id. An organization's history is readable by everybody holding `activity.read`
 * on it, so an address typed into this box would be an address published to the
 * roster - the one thing the invitation itself is careful never to do.
 */
export async function inviteOrgMemberAction(
    orgId: string,
    identifier: unknown,
    role: unknown
): Promise<{ emailed?: boolean; url?: string; sendError?: string; error?: string }> {
    const caller = await actor();
    const parsed = core.orgInviteSchema.safeParse({ identifier, role });
    if (!parsed.success) return invalid(parsed.error.issues[0]?.message, "errors.checkDetails");
    try {
        const access = await orgs.requireOrgPermission(caller, orgId, "people.manage");
        await orgs.requireRoleWithinOwn(access, orgId, parsed.data.role);
        const sent = await invitations.inviteToOrg(
            orgId,
            parsed.data.identifier,
            parsed.data.role,
            caller
        );
        // Named by the account it resolved to, or by the invite row for somebody
        // with no account - never by the address, which the organization's
        // history would otherwise publish to everybody who reads it.
        await record(
            caller.id,
            orgId,
            "org.member.invite",
            sent.kind === "account"
                ? { userId: sent.userId, role: parsed.data.role }
                : { inviteId: sent.inviteId, role: parsed.data.role, via: "email" }
        );
        refresh();
        if (sent.kind === "account") return {};
        return { emailed: !sent.sendError, url: sent.url, sendError: sent.sendError };
    } catch (caught) {
        return failure(caught, "errors.invite");
    }
}

/** Lookups one person may run from the invite field in a minute: typing with a
 *  debounce stays well under it, a script walking the directory does not. */
const INVITE_SEARCHES_PER_MINUTE = 60;

/**
 * The people the invite field suggests for what has been typed so far. Only
 * for somebody who may invite in this organization (`people.manage`), the
 * same check the invitation itself runs.
 */
export async function searchOrgInviteesAction(
    orgId: string,
    query: unknown
): Promise<{ people?: InviteCandidate[]; error?: string }> {
    const caller = await actor();
    const parsed = core.orgInviteSearchSchema.safeParse({ query });
    if (!parsed.success) return { people: [] };
    try {
        await orgs.requireOrgPermission(caller, String(orgId), "people.manage");
        const allowed = await rateLimit(
            `org-invite-search:${caller.id}`,
            INVITE_SEARCHES_PER_MINUTE,
            60_000
        );
        if (!allowed.ok)
            return { error: (await getTranslations("accountOrgs"))("people.invite.searchLimited") };
        return { people: await findInviteCandidates(String(orgId), caller, parsed.data.query) };
    } catch (caught) {
        return failure(caught, "people.invite.searchFailed");
    }
}

/** Send an emailed invitation again, under a new link. */
export async function resendOrgEmailInviteAction(
    orgId: string,
    inviteId: string
): Promise<{ url?: string; sendError?: string; error?: string }> {
    const caller = await actor();
    try {
        await orgs.requireOrgPermission(caller, orgId, "people.manage");
        const sent = await invitations.resendOrgEmailInvite(orgId, String(inviteId), caller);
        await record(caller.id, orgId, "org.member.invite.resend", { inviteId });
        refresh();
        return sent;
    } catch (caught) {
        return failure(caught, "errors.resend");
    }
}

/** Withdraw an emailed invitation. The link stops working at once. */
export async function revokeOrgEmailInviteAction(
    orgId: string,
    inviteId: string
): Promise<{ error?: string }> {
    const caller = await actor();
    try {
        await orgs.requireOrgPermission(caller, orgId, "people.manage");
        await invitations.revokeOrgEmailInvite(orgId, String(inviteId));
        await record(caller.id, orgId, "org.member.invite.revoke", { inviteId, via: "email" });
        refresh();
        return {};
    } catch (caught) {
        return failure(caught, "errors.withdraw");
    }
}

/**
 * The role an invitation offers unless whoever sends it picks another.
 *
 * Setting it to Restricted is how an organization makes least privilege the
 * starting point: everybody invited from then on arrives holding nothing but what
 * is granted to them. Nobody already on the roster is moved.
 */
export async function setOrgDefaultInviteRoleAction(
    orgId: string,
    role: unknown
): Promise<{ error?: string }> {
    const caller = await actor();
    const parsed = core.orgRoleSlugField.safeParse(role);
    if (!parsed.success) return invalid(parsed.error.issues[0]?.message, "errors.pickRole");
    try {
        const access = await orgs.requireOrgPermission(caller, orgId, "people.manage");
        await orgs.requireRoleWithinOwn(access, orgId, parsed.data);
        await orgs.setOrgDefaultInviteRole(orgId, parsed.data);
        await record(caller.id, orgId, "org.invite.default", { role: parsed.data });
        refresh();
        return {};
    } catch (caught) {
        return failure(caught, "errors.saveThat");
    }
}

export async function revokeOrgInvitationAction(
    orgId: string,
    invitationId: string
): Promise<{ error?: string }> {
    const caller = await actor();
    try {
        await orgs.requireOrgPermission(caller, orgId, "people.manage");
        await invitations.revokeOrgInvitation(orgId, invitationId);
        await record(caller.id, orgId, "org.member.invite.revoke", { invitationId });
        refresh();
        return {};
    } catch (caught) {
        return failure(caught, "errors.withdraw");
    }
}

/**
 * Accept or turn down an invitation.
 *
 * The one write here that nobody in the organization may make: it is checked
 * against the invitation's own account rather than against a permission, because
 * the whole point of an invitation is that the person asked is the only one who
 * can answer it.
 */
export async function respondToOrgInvitationAction(
    invitationId: string,
    accept: boolean
): Promise<{ slug?: string; restricted?: boolean; error?: string }> {
    const caller = await actor();
    try {
        const answered = await invitations.respondToInvitation(
            caller.id,
            String(invitationId),
            Boolean(accept)
        );
        await record(
            caller.id,
            answered.orgId,
            accept ? "org.member.invite.accept" : "org.member.invite.decline"
        );
        refresh();
        return accept ? { slug: answered.orgSlug, restricted: answered.restricted } : {};
    } catch (caught) {
        return failure(caught, "errors.answer");
    }
}

export async function setOrgMemberRoleAction(
    orgId: string,
    userId: string,
    role: string
): Promise<{ error?: string }> {
    const caller = await actor();
    try {
        const access = await orgs.requireOrgPermission(caller, orgId, "people.manage");
        // Both roles: the one they hold now and the one they are given.
        await orgs.requireMemberWithinOwn(access, orgId, String(userId));
        await orgs.requireRoleWithinOwn(access, orgId, String(role));
        await orgs.setOrgMemberRole(orgId, userId, role);
        await record(caller.id, orgId, "org.member.role", { userId, role });
        refresh();
        return {};
    } catch (caught) {
        return failure(caught, "errors.changeRole");
    }
}

/** Leave an organization. The same write as taking oneself off the roster,
 *  named for the one screen that offers it on its own - the list, where a
 *  restricted member sees the organization and nothing else. */
export async function leaveOrgAction(orgId: string): Promise<{ error?: string }> {
    const caller = await actor();
    return removeOrgMemberAction(orgId, caller.id);
}

export async function removeOrgMemberAction(
    orgId: string,
    userId: string
): Promise<{ error?: string }> {
    const caller = await actor();
    try {
        // Leaving is the one write anybody on the roster may make about
        // themselves - a restricted member included, who holds no permission here
        // at all and must still be able to go. Taking somebody else off takes
        // running the people here.
        if (userId !== caller.id) {
            const access = await orgs.requireOrgPermission(caller, orgId, "people.manage");
            await orgs.requireMemberWithinOwn(access, orgId, String(userId));
        } else {
            const access = await orgs.resolveOrgAccess(caller, orgId);
            if (!access || access.role === "successor") throw new orgs.OrgAccessError();
        }
        await orgs.removeOrgMember(orgId, userId);
        await record(
            caller.id,
            orgId,
            userId === caller.id ? "org.member.leave" : "org.member.remove",
            { userId }
        );
        refresh();
        return {};
    } catch (caught) {
        return failure(caught, "errors.removePerson");
    }
}

// ---------------------------------------------------------------------------
// Teams
// ---------------------------------------------------------------------------

export async function createTeamAction(
    orgId: string,
    input: unknown
): Promise<{ id?: string; error?: string }> {
    const caller = await actor();
    const parsed = core.teamSchema.safeParse(input);
    if (!parsed.success) return invalid(parsed.error.issues[0]?.message, "errors.checkDetails");
    try {
        await orgs.requireOrgPermission(caller, orgId, "teams.manage");
        const id = await orgs.createTeam(orgId, parsed.data);
        await record(caller.id, orgId, "org.team.create", { name: parsed.data.name });
        refresh();
        return { id };
    } catch (caught) {
        return failure(caught, "errors.createTeam");
    }
}

export async function updateTeamAction(
    teamId: string,
    input: unknown
): Promise<{ error?: string }> {
    const caller = await actor();
    const parsed = core.teamSchema.safeParse(input);
    if (!parsed.success) return invalid(parsed.error.issues[0]?.message, "errors.checkDetails");
    try {
        const { orgId } = await orgs.requireTeam(caller, teamId, "manage");
        await orgs.updateTeam(teamId, parsed.data);
        await record(caller.id, orgId, "org.team.update", { teamId, name: parsed.data.name });
        refresh();
        return {};
    } catch (caught) {
        return failure(caught, "errors.saveTeam");
    }
}

export async function deleteTeamAction(teamId: string): Promise<{ error?: string }> {
    const caller = await actor();
    try {
        // Deleting a team revokes everything it reached, so it takes the
        // organization rather than the team's own maintainer.
        const { orgId } = await orgs.requireTeam(caller, teamId, "read");
        await orgs.requireOrgPermission(caller, orgId, "teams.manage");
        await orgs.deleteTeam(teamId);
        await record(caller.id, orgId, "org.team.delete", { teamId });
        refresh();
        return {};
    } catch (caught) {
        return failure(caught, "errors.deleteTeam");
    }
}

export async function addTeamMemberAction(
    teamId: string,
    identifier: string,
    role: core.TeamRole
): Promise<{ error?: string }> {
    const caller = await actor();
    try {
        const { orgId } = await orgs.requireTeam(caller, teamId, "manage");
        const userId = await orgs.addTeamMember(teamId, identifier, role);
        await record(caller.id, orgId, "org.team.member.add", { teamId, userId, role });
        refresh();
        return {};
    } catch (caught) {
        return failure(caught, "errors.addToTeam");
    }
}

export async function setTeamMemberRoleAction(
    teamId: string,
    userId: string,
    role: core.TeamRole
): Promise<{ error?: string }> {
    const caller = await actor();
    try {
        const { orgId } = await orgs.requireTeam(caller, teamId, "manage");
        await orgs.setTeamMemberRole(teamId, userId, role);
        await record(caller.id, orgId, "org.team.member.role", { teamId, userId, role });
        refresh();
        return {};
    } catch (caught) {
        return failure(caught, "errors.changeRole");
    }
}

export async function removeTeamMemberAction(
    teamId: string,
    userId: string
): Promise<{ error?: string }> {
    const caller = await actor();
    try {
        const { orgId } = await orgs.requireTeam(
            caller,
            teamId,
            userId === caller.id ? "read" : "manage"
        );
        await orgs.removeTeamMember(teamId, userId);
        await record(caller.id, orgId, "org.team.member.remove", { teamId, userId });
        refresh();
        return {};
    } catch (caught) {
        return failure(caught, "errors.removeFromTeam");
    }
}

// ---------------------------------------------------------------------------
// Roles
// ---------------------------------------------------------------------------

export async function createOrgRoleAction(
    orgId: string,
    input: unknown
): Promise<{ error?: string }> {
    const caller = await actor();
    const parsed = core.orgRoleSchema.safeParse(input);
    if (!parsed.success) return invalid(parsed.error.issues[0]?.message, "errors.checkDetails");
    try {
        const access = await orgs.requireOrgPermission(caller, orgId, "roles.manage");
        orgs.requireWithinOwn(access, parsed.data.permissions);
        await roles.createOrgRole(orgId, parsed.data);
        await record(caller.id, orgId, "org.role.create", {
            slug: parsed.data.slug,
            permissions: parsed.data.permissions
        });
        refresh();
        return {};
    } catch (caught) {
        return failure(caught, "errors.createRole");
    }
}

export async function updateOrgRoleAction(
    orgId: string,
    slug: string,
    input: unknown
): Promise<{ error?: string }> {
    const caller = await actor();
    const parsed = core.orgRoleSchema.omit({ slug: true }).safeParse(input);
    if (!parsed.success) return invalid(parsed.error.issues[0]?.message, "errors.checkDetails");
    try {
        const access = await orgs.requireOrgPermission(caller, orgId, "roles.manage");
        // The grants written, and the role as it stands: narrowing a role that
        // reaches further than the actor's is taking from people above them.
        orgs.requireWithinOwn(access, parsed.data.permissions);
        await orgs.requireRoleWithinOwn(access, orgId, String(slug));
        await roles.updateOrgRole(orgId, slug, parsed.data);
        // What a role may do is the one change here that silently moves what
        // other people can do, so the grants themselves go into the record.
        await record(caller.id, orgId, "org.role.update", {
            slug,
            permissions: parsed.data.permissions
        });
        refresh();
        return {};
    } catch (caught) {
        return failure(caught, "errors.saveRole");
    }
}

export async function deleteOrgRoleAction(
    orgId: string,
    slug: string
): Promise<{ error?: string }> {
    const caller = await actor();
    try {
        await orgs.requireOrgPermission(caller, orgId, "roles.manage");
        await roles.deleteOrgRole(orgId, slug);
        await record(caller.id, orgId, "org.role.delete", { slug });
        refresh();
        return {};
    } catch (caught) {
        return failure(caught, "errors.deleteRole");
    }
}

/** What a team can reach, and the people on it, fetched when its panel opens
 *  rather than sent with the page - most visits open no team at all. */
export async function teamDetailAction(teamId: string): Promise<{
    members?: orgs.TeamMemberView[];
    grants?: orgs.TeamGrantView[];
    canManage?: boolean;
    error?: string;
}> {
    const caller = await actor();
    try {
        const { canManage } = await orgs.requireTeam(caller, teamId, "read");
        const [members, grants] = await Promise.all([
            orgs.listTeamMembers(teamId, caller),
            orgs.listTeamGrants(teamId)
        ]);
        return { members, grants, canManage };
    } catch (caught) {
        return failure(caught, "errors.readTeam");
    }
}
// ---------------------------------------------------------------------------
// One member: their page in the organization
// ---------------------------------------------------------------------------

const memberIds = z.object({ orgId: z.string().uuid(), userId: z.string().uuid() });

/** One team a member is on, for their detail sheet. */
export interface OrgMemberTeamRow {
    readonly id: string;
    readonly name: string;
    readonly role: string;
}

/** Everything a member's detail sheet draws besides their shares and history. */
export interface OrgMemberDetail {
    /** The role they hold, or go back to when restored. */
    readonly role: string;
    readonly suspendedAt: string | null;
    /** What their role alone gives them. */
    readonly rolePermissions: readonly string[];
    readonly overrides: readonly core.OrgPermissionOverride[];
    readonly teams: readonly OrgMemberTeamRow[];
    /** Whether the reader may read the organization's history of them. */
    readonly canReadHistory: boolean;
}

/**
 * One member's role, overrides, suspension and teams, for their detail sheet.
 * Whoever runs the roster reads anybody's; a member reads only their own.
 */
export async function orgMemberDetailAction(
    orgId: string,
    userId: string
): Promise<{ detail?: OrgMemberDetail; error?: string }> {
    const caller = await actor();
    const ids = memberIds.safeParse({ orgId, userId });
    if (!ids.success)
        return { error: (await getTranslations("accountOrgs"))("errors.memberFailed") };
    try {
        const access =
            ids.data.userId === caller.id
                ? await orgs.resolveOrgAccess(caller, ids.data.orgId)
                : await orgs.requireOrgPermission(caller, ids.data.orgId, "people.manage");
        if (!access) throw new orgs.OrgAccessError();
        const [state, teams] = await Promise.all([
            orgs.orgMemberState(ids.data.orgId, ids.data.userId),
            orgs.listMemberTeams(ids.data.orgId, ids.data.userId)
        ]);
        if (!state)
            throw new orgs.OrgError((await getTranslations("accountOrgs"))("errors.notMember"));
        return {
            detail: { ...state, teams, canReadHistory: orgs.orgCan(access, "activity.read") }
        };
    } catch (caught) {
        return failure(caught, "errors.memberFailed");
    }
}

/**
 * Switch one organization permission on or off for one member, on top of their
 * role, or hand it back to the role. Running the roster is what this takes,
 * nobody changes their own, and what is switched on or handed back to the role
 * has to be within the actor's own reach, as a role they hand out does.
 */
export async function setOrgMemberOverrideAction(
    orgId: string,
    userId: string,
    input: unknown
): Promise<{ error?: string }> {
    const caller = await actor();
    const ids = memberIds.safeParse({ orgId, userId });
    const parsed = core.orgOverrideSchema.safeParse(input);
    if (!ids.success || !parsed.success)
        return invalid(parsed.error?.issues[0]?.message, "errors.checkDetails");
    try {
        if (ids.data.userId === caller.id) {
            throw new orgs.OrgError((await getTranslations("accountOrgs"))("errors.overrideSelf"));
        }
        const access = await orgs.requireOrgPermission(caller, ids.data.orgId, "people.manage");
        await orgs.requireMemberWithinOwn(access, ids.data.orgId, ids.data.userId);
        if (parsed.data.effect !== "deny") orgs.requireWithinOwn(access, [parsed.data.permission]);
        await orgs.setOrgMemberOverride(
            ids.data.orgId,
            ids.data.userId,
            parsed.data.permission,
            parsed.data.effect,
            caller.id
        );
        await record(caller.id, ids.data.orgId, "org.member.permission", {
            userId: ids.data.userId,
            permission: parsed.data.permission,
            effect: parsed.data.effect
        });
        refresh();
        return {};
    } catch (caught) {
        return failure(caught, "errors.overrideFailed");
    }
}

/** Suspend a member, or restore one: on the roster either way. Nobody suspends
 *  themselves, and a member whose reach is beyond the actor's is not theirs. */
export async function setOrgMemberSuspendedAction(
    orgId: string,
    userId: string,
    suspended: boolean
): Promise<{ error?: string }> {
    const caller = await actor();
    const ids = memberIds.safeParse({ orgId, userId });
    if (!ids.success || typeof suspended !== "boolean")
        return invalid(undefined, "errors.checkDetails");
    try {
        if (ids.data.userId === caller.id) {
            throw new orgs.OrgError((await getTranslations("accountOrgs"))("errors.suspendSelf"));
        }
        const access = await orgs.requireOrgPermission(caller, ids.data.orgId, "people.manage");
        await orgs.requireMemberWithinOwn(access, ids.data.orgId, ids.data.userId);
        if (suspended) await orgs.suspendOrgMember(ids.data.orgId, ids.data.userId, caller.id);
        else await orgs.restoreOrgMember(ids.data.orgId, ids.data.userId);
        await record(
            caller.id,
            ids.data.orgId,
            suspended ? "org.member.suspend" : "org.member.restore",
            {
                userId: ids.data.userId
            }
        );
        refresh();
        return {};
    } catch (caught) {
        return failure(caught, suspended ? "errors.suspendFailed" : "errors.restoreFailed");
    }
}

/** One share of the organization's things a member holds, worded for the sheet. */
export interface MemberAccessRow {
    readonly grantId: string;
    readonly subject: string;
    readonly subjectId: string;
    readonly name: string | null;
    readonly kind: string;
    readonly href: string | null;
    readonly capability: string;
    readonly via: "person" | "team" | "role";
    readonly viaName: string | null;
}

/**
 * What one member reaches among the organization's things and why. Whoever runs
 * the roster reads it; anybody else reads only their own.
 */
export async function orgMemberAccessAction(
    orgId: string,
    userId: string
): Promise<{ rows?: MemberAccessRow[]; error?: string }> {
    const caller = await actor();
    const ids = memberIds.safeParse({ orgId, userId });
    if (!ids.success)
        return { error: (await getTranslations("accountOrgs"))("errors.accessFailed") };
    try {
        if (ids.data.userId !== caller.id) {
            await orgs.requireOrgPermission(caller, ids.data.orgId, "people.manage");
        } else if (!(await orgs.resolveOrgAccess(caller, ids.data.orgId)))
            throw new orgs.OrgAccessError();
        const { memberGrants } = await import("@/lib/access/org-member-access");
        const { wordGrants } = await import("@/lib/access/grant-words");
        return { rows: await wordGrants(await memberGrants(ids.data.orgId, ids.data.userId)) };
    } catch (caught) {
        return failure(caught, "errors.accessFailed");
    }
}

/** One of the organization's things a member can be given from their sheet. */
export interface OrgThingRow {
    readonly subject: string;
    readonly subjectId: string;
    readonly name: string;
    readonly kind: string;
    /** The capabilities it can be shared with, weakest first, worded. */
    readonly capabilities: readonly { value: string; label: string }[];
}

/**
 * The organization's things whose name matches, that the reader may share - the
 * same check each thing's own share dialog makes - for handing one to a member.
 * Bounded per kind and filtered in the database.
 */
export async function findOrgThingsAction(
    orgId: string,
    query: string
): Promise<{ things?: OrgThingRow[]; error?: string }> {
    const caller = await actor();
    const ids = z
        .object({ orgId: z.string().uuid(), query: z.string().trim().max(100) })
        .safeParse({ orgId, query });
    if (!ids.success)
        return { error: (await getTranslations("accountOrgs"))("errors.thingsFailed") };
    try {
        await orgs.requireOrgPermission(caller, ids.data.orgId, "people.manage");
        if (ids.data.query.length < 2) return { things: [] };
        const session = await requireUser();
        const { findOrgThings } = await import("@/lib/access/org-resources");
        const { requireMayShare } = await import("@/lib/access/sharing-service");
        const { wordGrants, capabilityWords } = await import("@/lib/access/grant-words");
        const found = await findOrgThings(ids.data.orgId, ids.data.query);
        const shareable = (
            await Promise.all(
                found.map(async (thing) =>
                    core.isGrantSubject(thing.subject) &&
                    core.subjectPrincipals(thing.subject).includes("user") &&
                    (await requireMayShare(session, thing.subject, thing.subjectId).then(
                        () => true,
                        () => false
                    ))
                        ? [thing]
                        : []
                )
            )
        ).flat();
        const worded = await wordGrants(shareable.map((thing) => ({ ...thing, capability: "" })));
        const words = await capabilityWords();
        return {
            things: worded.map((thing) => ({
                subject: thing.subject,
                subjectId: thing.subjectId,
                name: thing.name,
                kind: thing.kind,
                capabilities: core
                    .grantCapabilities(thing.subject as core.GrantSubject)
                    .map((value) => ({ value, label: words(value) }))
            }))
        };
    } catch (caught) {
        return failure(caught, "errors.thingsFailed");
    }
}

/** One entry of the organization's history about a member. */
export interface OrgMemberHistoryRow {
    readonly id: string;
    readonly at: string;
    readonly actorName: string;
    readonly action: string;
    readonly metadata: string;
    readonly summary: string;
    readonly count: number;
    readonly firstAt: string;
    readonly occurrences: readonly { id: string; at: string }[];
}

/** The newest entries of the organization's history that name this member: role
 *  and permission changes, suspension, teams. Reading the history is what it
 *  takes, as on the Activity screen. */
export async function orgMemberHistoryAction(
    orgId: string,
    userId: string
): Promise<{ rows?: OrgMemberHistoryRow[]; error?: string }> {
    const caller = await actor();
    const ids = memberIds.safeParse({ orgId, userId });
    if (!ids.success)
        return { error: (await getTranslations("accountOrgs"))("errors.historyFailed") };
    try {
        await orgs.requireOrgPermission(caller, ids.data.orgId, "activity.read");
        const { queryAudit } = await import("@/lib/audit-query");
        const page = await queryAudit(
            { kind: "org", orgId: ids.data.orgId },
            core.auditFilterSchema.parse({
                q: `"userId":"${ids.data.userId}"`,
                limit: MEMBER_HISTORY_MAX
            })
        );
        return {
            rows: page.items.map((entry) => ({
                id: entry.id,
                at: entry.at,
                actorName: entry.actorName,
                action: entry.action,
                metadata: entry.metadata,
                summary: entry.summary,
                count: entry.count,
                firstAt: entry.firstAt,
                occurrences: entry.occurrences
            }))
        };
    } catch (caught) {
        return failure(caught, "errors.historyFailed");
    }
}

/** The most history entries a member's sheet draws; the rest is on Activity. */
const MEMBER_HISTORY_MAX = 30;
