/**
 * Who is in the organization, what each of them is here as, and what that
 * reaches.
 *
 * The roster and the teams answer each other: a person's row names the teams
 * they are on, and a team's panel names what it reaches, so "why can this person
 * see that space" is always one click from wherever the question came up.
 */

import { prisma } from "@polaris/db";
import * as core from "@polaris/core";
import { PeopleView } from "./people-view";
import { hasOrgPermission } from "@polaris/core";
import { getLocale, getTranslations } from "@/lib/i18n/request";
import { requireMayShare, shareHref } from "@/lib/access/sharing-service";
import { WORDED_CAPABILITIES } from "@/lib/access/capability-words";
import { outsideCollaborators } from "@/lib/access/org-resources";
import type { OutsideCollaboratorRow } from "@/components/access/outside-collaborators";
import { listOrgRoles } from "@/lib/orgs/role-service";
import { organizationPolicy } from "@/lib/orgs/policy";
import { listOrgMembers } from "@/lib/orgs/org-service";
import { requireOrgPage, type OrgPageContext } from "@/lib/orgs/page-access";
import { listOrgEmailInvites, listOrgInvitations } from "@/lib/orgs/invitation-service";

export const dynamic = "force-dynamic";

export default async function OrganizationPeoplePage({
    params
}: {
    params: Promise<{ slug: string }>;
}) {
    const { slug } = await params;
    const { org, access, user } = await requireOrgPage(slug);

    const viewer = { id: user.id, isAdmin: user.isAdmin };
    const canManage = hasOrgPermission(access.permissions, "people.manage");
    const [members, invitations, emailed, roles, policy, settings, outside] = await Promise.all([
        listOrgMembers(org.id, viewer),
        listOrgInvitations(org.id, viewer),
        listOrgEmailInvites(org.id, { canManage }),
        listOrgRoles(org.id),
        organizationPolicy(),
        prisma.organization.findUnique({ where: { id: org.id }, select: { defaultInviteRole: true } }),
        // Who holds one of its things from off the roster: for whoever runs it.
        canManage ? outsideRows(org.id, user) : Promise.resolve([])
    ]);

    return (
        <PeopleView
            orgId={org.id}
            orgSlug={org.slug}
            members={members}
            invitations={invitations}
            emailed={emailed}
            roles={roles.map((role) => ({
                slug: role.slug,
                name: role.name,
                description: role.description
            }))}
            defaultInviteRole={settings?.defaultInviteRole ?? "member"}
            currentUserId={user.id}
            canManage={canManage}
            // Whether an address with no account can be invited from here, so
            // the form can say so before somebody types one rather than after.
            canInviteNewPeople={
                policy.newPeople === "managers" || (policy.newPeople === "admins" && user.isAdmin)
            }
            memberLimit={policy.maxMembers}
            outside={outside}
        />
    );
}

/** The organization's outside collaborators, worded for the reader: each thing's
 *  kind and capability in their language, and where it opens. Only the things
 *  the reader may share themselves are listed, the same check removing one runs. */
async function outsideRows(orgId: string, viewer: OrgPageContext["user"]): Promise<OutsideCollaboratorRow[]> {
    const listed = await outsideCollaborators(orgId);
    if (listed.length === 0) return [];
    const subjects = [...new Set(listed.flatMap((person) => person.grants.map((grant) => `${grant.subject}:${grant.subjectId}`)))];
    const shareable = new Set(
        (
            await Promise.all(
                subjects.map(async (key) => {
                    const at = key.indexOf(":");
                    const subject = key.slice(0, at);
                    if (!core.isGrantSubject(subject)) return null;
                    return requireMayShare(viewer, subject, key.slice(at + 1)).then(
                        () => key,
                        () => null
                    );
                })
            )
        ).filter((key): key is string => key !== null)
    );
    const people = listed
        .map((person) => ({ ...person, grants: person.grants.filter((grant) => shareable.has(`${grant.subject}:${grant.subjectId}`)) }))
        .filter((person) => person.grants.length > 0);
    if (people.length === 0) return [];
    const [common, components, accountOrgs, locale] = await Promise.all([
        getTranslations("common"),
        getTranslations("components"),
        getTranslations("accountOrgs"),
        getLocale()
    ]);
    const kind = (subject: string) => {
        if (core.isCoreGrantSubject(subject)) return common(`share.subjects.${subject}` as Parameters<typeof common>[0]);
        const declared = core.appShareSubject(subject);
        return declared?.label[locale] ?? declared?.label["en-US"] ?? accountOrgs("people.outside.otherKind");
    };
    const capability = (one: string) =>
        WORDED_CAPABILITIES.has(one)
            ? components(`share.capabilities.${one}.label` as Parameters<typeof components>[0])
            : accountOrgs("people.outside.otherCapability");
    return Promise.all(
        people.map(async (person) => ({
            userId: person.userId,
            name: person.name,
            grants: await Promise.all(
                person.grants.map(async (grant) => ({
                    grantId: grant.grantId,
                    subject: grant.subject,
                    subjectId: grant.subjectId,
                    name: grant.name,
                    kind: kind(grant.subject),
                    href: core.isGrantSubject(grant.subject) ? await shareHref(grant.subject, grant.subjectId) : null,
                    capability: capability(grant.capability)
                }))
            )
        }))
    );
}
