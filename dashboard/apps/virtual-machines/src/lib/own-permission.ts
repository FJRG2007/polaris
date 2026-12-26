/**
 * Virtual machines' own permissions as the host's checks take them. They come
 * from the app's manifest (`polaris.catalog.permissionDefs`) and are registered
 * when the app is; core's `Permission` names only the built-in ones.
 * Client-safe: no import beyond a type.
 */

import type { Permission } from "@polaris/core";

export type VmPermission = "virtual-machines.use" | "virtual-machines.manage";

export function own(permission: VmPermission): Permission {
    return permission as string as Permission;
}
