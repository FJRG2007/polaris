/**
 * The organization permissions this Polaris lists right now, for the role editor
 * and a member's own overrides: Polaris's own, and those of the installed apps
 * (registered from each app's manifest, `orgPermissionDefs`, when its code loads)
 * worded in the reader's language. A grant of an app's permission is kept while
 * the app is not installed, only not listed (BUG-0230). Server-only.
 */

import { getLocale } from "@/lib/i18n/request";
import { aliasedAppId } from "@/lib/app-aliases";
import { isAppInstalled } from "@/lib/apps/install-presence";
import { installedPermissionApps } from "@/lib/permission-presence";
import { appOrgPermissions, listedOrgPermissions } from "@polaris/core";

export interface OrgPermissionCatalog {
    /** Every permission key listed, Polaris's and the installed apps'. */
    readonly listed: string[];
    /** The installed apps' own, worded, each with the app it belongs to. */
    readonly appPermissions: { key: string; label: string; area: string; app: string }[];
}

export async function orgPermissionCatalog(): Promise<OrgPermissionCatalog> {
    const declared = appOrgPermissions();
    const [installed, locale, present] = await Promise.all([
        installedPermissionApps(),
        getLocale(),
        Promise.all(
            [...new Set(declared.map((definition) => definition.app))].map(async (app) =>
                (await isAppInstalled(app).catch(() => false)) ? [app] : []
            )
        ).then((apps) => apps.flat())
    ]);
    const words = (text: Readonly<Record<string, string>>) => text[locale] ?? text["en-US"] ?? "";
    return {
        listed: listedOrgPermissions([...installed, ...present]),
        appPermissions: declared
            .filter((definition) => present.includes(definition.app))
            .map((definition) => ({
                key: definition.key,
                label: words(definition.label),
                area: definition.area ? words(definition.area) : definition.app,
                app: aliasedAppId(definition.app)
            }))
    };
}
