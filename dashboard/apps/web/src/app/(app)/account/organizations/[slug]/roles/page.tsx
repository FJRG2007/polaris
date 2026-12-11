/**
 * What the organization's roles are, and what holding one lets you do.
 *
 * Only somebody the organization trusted with `roles.manage` gets here, because
 * this screen is the one that decides what everybody else can reach - and a role
 * editor that anybody can open is not an access model.
 */

import { appOrgPermissions, listedOrgPermissions } from "@polaris/core";
import { RolesView } from "./roles-view";
import { getLocale } from "@/lib/i18n/request";
import { isAppInstalled } from "@/lib/apps/install-presence";
import { listOrgRoles } from "@/lib/orgs/role-service";
import { requireOrgPage } from "@/lib/orgs/page-access";
import { installedPermissionApps } from "@/lib/permission-presence";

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
    const declared = appOrgPermissions();
    const [roles, installed, locale, present] = await Promise.all([
        listOrgRoles(org.id),
        installedPermissionApps(),
        getLocale(),
        Promise.all(
            [...new Set(declared.map((definition) => definition.app))].map(async (app) =>
                (await isAppInstalled(app).catch(() => false)) ? [app] : []
            )
        ).then((apps) => apps.flat())
    ]);
    const words = (text: Readonly<Record<string, string>>) => text[locale] ?? text["en-US"] ?? "";

    return (
        <RolesView
            orgId={org.id}
            orgSlug={org.slug}
            roles={roles}
            listed={listedOrgPermissions([...installed, ...present])}
            appPermissions={declared
                .filter((definition) => present.includes(definition.app))
                .map((definition) => ({
                    key: definition.key,
                    label: words(definition.label),
                    area: definition.area ? words(definition.area) : definition.app
                }))}
        />
    );
}
