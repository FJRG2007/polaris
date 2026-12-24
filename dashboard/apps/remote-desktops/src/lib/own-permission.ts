/**
 * Remote desktops' own permissions as the host's checks take them. They come
 * from the app's manifest (`polaris.catalog.permissionDefs`); core's
 * `Permission` names only the built-in ones, so a key is handed over through
 * here and checked at runtime like any other. Client-safe.
 */

import type { Permission } from "@polaris/core";

export type RemoteDesktopsPermission =
    | "remote-desktops.use"
    | "remote-desktops.manage"
    | "remote-desktops.help"
    | "remote-desktops.devices";

export function own(permission: RemoteDesktopsPermission): Permission {
    return permission as string as Permission;
}
