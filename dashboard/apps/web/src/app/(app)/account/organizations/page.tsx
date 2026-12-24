/**
 * Organizations (/account/organizations): the groups this account belongs to.
 *
 * An account setting rather than an app of its own, because an organization is
 * not somewhere you work - it is who the work belongs to. What you actually do
 * with one happens in Tasks, through the teams it hands spaces to.
 */

import { cn, settingType } from "@polaris/ui";
import { requireUser } from "@/lib/session";
import { Messages } from "@/components/i18n/messages";
import { getTranslations } from "@/lib/i18n/request";
import { OrganizationsView } from "./organizations-view";
import { IncomingTransfers } from "@/components/transfer/incoming-transfers";
import { listMyOrgs, ownedOrgCount } from "@/lib/orgs/org-service";
import { listMyInvitations } from "@/lib/orgs/invitation-service";
import { canCreateOrganization, organizationPolicy } from "@/lib/orgs/policy";

export const dynamic = "force-dynamic";

export default async function OrganizationsPage() {
    const user = await requireUser();
    const [orgs, invitations, owned, policy] = await Promise.all([
        listMyOrgs(user.id),
        listMyInvitations(user.id),
        ownedOrgCount(user.id),
        organizationPolicy()
    ]);
    const creation = await canCreateOrganization(user.isAdmin, owned);
    const t = await getTranslations("accountOrgs");

    return (
        <div className="mx-auto flex w-full max-w-3xl flex-col gap-4">
            <div>
                <h1 className="text-[1.0625rem] font-semibold tracking-tight">{t("list.title")}</h1>
                <p className={cn(settingType.body, "text-muted-foreground")}>{t("list.intro")}</p>
            </div>
            <Messages namespaces={["accountOrgs", "validation"]}>
                <IncomingTransfers />
                <OrganizationsView
                    orgs={orgs}
                    invitations={invitations}
                    canCreate={creation.ok}
                    blockedReason={creation.ok ? null : creation.reason}
                    memberLimit={policy.maxMembers}
                />
            </Messages>
        </div>
    );
}
