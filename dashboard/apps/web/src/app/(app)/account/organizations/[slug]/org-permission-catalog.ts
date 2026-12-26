"use client";

/**
 * The organization's permissions as a person reads them: grouped by the app they
 * act in, each group under that app's name and mark, each entry saying the
 * concrete thing it lets somebody do there.
 *
 * Shared by the role editor and a member's own overrides, so both list exactly
 * the same catalog in exactly the same order. Display only: the keys a role or
 * an override stores never change, whatever a group is called here.
 */

import { useMemo } from "react";
import * as core from "@polaris/core";
import type { NamespaceKey } from "@/lib/i18n/types";
import type { Section } from "@/lib/permission-sections";
import { useTranslations } from "@/components/i18n/i18n-provider";

/** Everything a role can be given, minus the one every role already has. */
export const GRANTABLE = core.ORG_PERMISSIONS.filter((permission) => permission !== "org.read");

/** An organization permission an installed app brings (`orgPermissionDefs`),
 *  worded on the server in the reader's language. */
export interface AppOrgPermissionView {
    readonly key: string;
    readonly label: string;
    /** The app's name as its manifest gives it, which heads its group. */
    readonly area: string;
    /** The app registry id whose mark stands beside the group. */
    readonly app?: string;
}

/** What each permission is called on screen. Core's own labels are the English
 *  source; the keys here are checked against the catalog by the compiler. */
export const PERMISSION_LABELS: Readonly<
    Record<core.CoreOrgPermission, NamespaceKey<"accountOrgs">>
> = {
    "org.read": "roles.permissions.orgRead",
    "settings.manage": "roles.permissions.settingsManage",
    "activity.read": "roles.permissions.activityRead",
    "people.manage": "roles.permissions.peopleManage",
    "teams.manage": "roles.permissions.teamsManage",
    "roles.manage": "roles.permissions.rolesManage",
    "spaces.manage": "roles.permissions.spacesManage",
    "deploy.manage": "roles.permissions.deployManage",
    "domains.manage": "roles.permissions.domainsManage",
    "vault.manage": "roles.permissions.vaultManage",
    "drive.manage": "roles.permissions.driveManage",
    "mail.manage": "roles.permissions.mailManage",
    "agents.manage": "roles.permissions.agentsManage",
    "polar.manage": "roles.permissions.polarManage",
    "automations.run": "roles.permissions.automationsRun",
    "automations.edit": "roles.permissions.automationsEdit",
    "automations.manage": "roles.permissions.automationsManage"
};

/** Each of core's groups by the name the reader sees. Closed over the areas core
 *  declares, so a group added there does not compile until it is named here. */
export const AREA_LABELS: Readonly<Record<core.OrgPermissionArea, NamespaceKey<"accountOrgs">>> = {
    Organization: "roles.areas.organization",
    Apps: "roles.areas.apps",
    Vault: "roles.areas.vault",
    Mail: "roles.areas.mail",
    Drive: "roles.areas.drive",
    Tasks: "roles.areas.tasks",
    Polar: "roles.areas.polar"
};

/** One entry of the catalog. */
export interface OrgPermissionItem {
    readonly id: string;
    readonly label: string;
}

/** Which group an app's permission is listed in: its app, or its area when it names none. */
const appGroup = (permission: AppOrgPermissionView): string => permission.app ?? permission.area;

/**
 * The catalog as sections: the organization's own group first, then one per app
 * in core's order, then each installed app's own under its name. A group with
 * nothing listed is left out rather than drawn empty.
 */
export function useOrgPermissionSections(
    listed: ReadonlySet<string>,
    fromApps: readonly AppOrgPermissionView[]
): Section<OrgPermissionItem>[] {
    const t = useTranslations("accountOrgs");
    return useMemo(
        () =>
            [
                ...core.ORG_PERMISSION_AREAS.map((area) => {
                    const permissions = GRANTABLE.filter(
                        (permission) => core.ORG_PERMISSION_META[permission].area === area
                    );
                    return {
                        id: `org:${area}`,
                        label: t(AREA_LABELS[area]),
                        app: permissions[0]
                            ? core.ORG_PERMISSION_META[permissions[0]].appIcon
                            : null,
                        items: permissions
                            .filter((permission) => listed.has(permission))
                            .map((permission) => ({
                                id: permission,
                                label: t(PERMISSION_LABELS[permission])
                            }))
                    };
                }),
                // One group per app, whatever areas its permissions name: two
                // groups under one logo read as the same app listed twice.
                ...[...new Set(fromApps.map(appGroup))].map((group) => {
                    const entries = fromApps.filter((permission) => appGroup(permission) === group);
                    return {
                        id: `app:${group}`,
                        label: entries[0]!.area,
                        app: entries[0]?.app ?? null,
                        items: entries
                            .filter((permission) => listed.has(permission.key))
                            .map((permission) => ({ id: permission.key, label: permission.label }))
                    };
                })
            ].filter((section) => section.items.length > 0),
        [t, listed, fromApps]
    );
}
