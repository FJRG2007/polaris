/**
 * What the organization's roles are, and what holding one lets you do.
 *
 * Only somebody the organization trusted with `roles.manage` gets here, because
 * this screen is the one that decides what everybody else can reach - and a role
 * editor that anybody can open is not an access model.
 */

import { RolesView } from "./roles-view";
import { listOrgRoles } from "@/lib/orgs/role-service";
import { orgPermissionCatalog } from "@/lib/orgs/permission-catalog";
import { requireOrgPage } from "@/lib/orgs/page-access";

export const dynamic = "force-dynamic";

export default async function OrganizationRolesPage({
    params
}: {
    params: Promise<{ slug: string }>;
}) {
    const { slug } = await params;
    const { org } = await requireOrgPage(slug, "roles.manage");

    // What installed apps let a role do: registered from each app's manifest
    // (`orgPermissionDefs`) when its code loads, and listed only while it is
    // installed. A role keeps a grant of one either way (BUG-0230).
    const [roles, catalog] = await Promise.all([listOrgRoles(org.id), orgPermissionCatalog()]);

    return (
        <RolesView
            orgId={org.id}
            orgSlug={org.slug}
            roles={roles}
            listed={catalog.listed}
            appPermissions={catalog.appPermissions}
        />
    );
}
