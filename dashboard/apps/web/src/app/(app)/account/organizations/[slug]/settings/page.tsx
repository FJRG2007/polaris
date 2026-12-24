/**
 * The organization's own settings: what it is called, what it looks like, and -
 * for its owner alone - handing it on, or ending it.
 *
 * The split is deliberate. A name, a photo and a handle are things the people
 * running an organization change; giving the organization away and deleting it
 * are not, and no role anybody writes can be given them.
 *
 * Which is why the screen is not behind one permission. Two different people
 * arrive here for two different reasons - somebody who runs the organization, and
 * the successor its owner named, who may do nothing here except end it - and each
 * is shown only their half. Somebody who is neither is answered as though the
 * screen did not exist, exactly as every other organization screen answers.
 */

import { notFound } from "next/navigation";
import { requireUser } from "@/lib/session";
import { SettingsView } from "./settings-view";
import { Messages } from "@/components/i18n/messages";
import { hasOrgPermission } from "@polaris/core";
import { requireOrgFrame } from "@/lib/orgs/page-access";
import { canDeleteOrg, listOrgMembers, orgDeletionImpact } from "@/lib/orgs/org-service";
import { effectiveOrgSuccessor } from "@/lib/successor-service";
import { orgChatOffered } from "@/lib/chat/isolation";
import { prisma } from "@polaris/db";
import { orgAvatarUrl } from "@/lib/avatar-url";
import { tagOfOrg } from "@/lib/name-tags/name-tag-service";
import { sealedChatServed } from "@/lib/chat/e2ee/flag";
import { inactiveDeviceDays } from "@/lib/chat/e2ee/mls-delivery";
import { inheritedSessionLimits } from "@/lib/session-limits";
import { parseSessionLimitLayer, readExternalSharingLevel } from "@polaris/core";

export const dynamic = "force-dynamic";

export default async function OrganizationSettingsPage({
    params
}: {
    params: Promise<{ slug: string }>;
}) {
    const { slug } = await params;
    const user = await requireUser();
    const { org, access } = await requireOrgFrame(slug);

    // Deleting is wider than running the organization - the successor the owner
    // named can do it and nothing else - so it is asked rather than read off the
    // membership.
    const canManage = hasOrgPermission(access.permissions, "settings.manage");
    const canDelete = await canDeleteOrg({ id: user.id, isAdmin: user.isAdmin }, org.id);
    if (!canManage && !canDelete) notFound();

    // Each half's inputs are only fetched for somebody who will be shown it.
    const [
        members,
        impact,
        successor,
        chatOffered,
        chat,
        nameTag,
        instanceDeviceDays,
        inheritedLimits
    ] = await Promise.all([
        access.isOwner
            ? listOrgMembers(org.id, { id: user.id, isAdmin: user.isAdmin })
            : Promise.resolve([]),
        canDelete
            ? orgDeletionImpact(org.id)
            : Promise.resolve({ spaces: 0, tasks: 0, projects: 0, drive: false }),
        // The owner alone. Who answers for an organization when its owner is gone
        // is the owner's decision and nobody else's business - a member holding
        // `settings.manage` is not shown the name, let alone offered the field.
        access.isOwner ? effectiveOrgSuccessor(org.id) : Promise.resolve(null),
        orgChatOffered(),
        prisma.organization.findUnique({
            where: { id: org.id },
            select: {
                chatIsolated: true,
                image: true,
                sealedDeviceDays: true,
                sessionLimits: true,
                externalSharing: true
            }
        }),
        canManage ? tagOfOrg(org.id) : Promise.resolve(null),
        // Only while sealed chat is served: the limit means nothing otherwise.
        canManage && (await sealedChatServed()) ? inactiveDeviceDays() : Promise.resolve(null),
        // What the instance sets above the organization's session limits.
        canManage
            ? inheritedSessionLimits("organization", { userId: user.id, isAdmin: user.isAdmin })
            : Promise.resolve(null)
    ]);

    // The photo card is the account screens' own, and reads their namespace.
    return (
        <Messages namespaces={["account", "badges"]}>
            <SettingsView
                org={org}
                isOwner={access.isOwner}
                canManage={canManage}
                canDelete={canDelete}
                candidates={members
                    .filter((member) => member.role !== "owner")
                    .map((member) => ({ userId: member.userId, name: member.name }))}
                successor={successor}
                impact={impact}
                chatIsolated={chat?.chatIsolated === true}
                chatOffered={chatOffered}
                externalSharing={readExternalSharingLevel(chat?.externalSharing)}
                nameTag={nameTag}
                nameTagStaff={user.isAdmin}
                orgImage={chat?.image ? orgAvatarUrl(org.id) : null}
                sessionLimits={
                    inheritedLimits
                        ? {
                              value: parseSessionLimitLayer(chat?.sessionLimits ?? null),
                              inherited: inheritedLimits
                          }
                        : null
                }
                sealedDevices={
                    instanceDeviceDays === null
                        ? null
                        : { days: chat?.sealedDeviceDays ?? null, instance: instanceDeviceDays }
                }
            />
        </Messages>
    );
}
