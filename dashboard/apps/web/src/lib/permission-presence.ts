/**
 * Which of the apps that bring permissions this Polaris has installed, so the
 * permission lists (a person's capabilities, the instance and organization role
 * editors) show only what is here. One cached presence check per such app, not
 * per permission or per area.
 *
 * Server-only.
 */

import { isAppInstalled } from "@/lib/apps/install-presence";
import { ORG_PERMISSION_APPS, PERMISSION_APPS, knownPermissions, listedPermissions, permissionMeta, type Permission } from "@polaris/core";

/** The installed apps among those any instance or organization permission names,
 *  an app's own permissions from its manifest included. */
export async function installedPermissionApps(): Promise<string[]> {
    const registered = knownPermissions().flatMap((permission) => permissionMeta(permission).app ?? []);
    const named = [...new Set([...PERMISSION_APPS, ...ORG_PERMISSION_APPS, ...registered])];
    const verdicts = await Promise.all(
        named.map(async (app) => [app, await isAppInstalled(app).catch(() => false)] as const)
    );
    return verdicts.filter(([, present]) => present).map(([app]) => app);
}

/** The permissions among `scopes` whose app is installed, or that need none: what
 *  a key's permission picker offers. A key already holding another keeps it. */
export async function installedScopes(scopes: readonly Permission[]): Promise<Permission[]> {
    const listed = new Set(listedPermissions(await installedPermissionApps()));
    return scopes.filter((scope) => listed.has(scope));
}
