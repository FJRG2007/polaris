/**
 * Finance's own permissions as the host's checks take them.
 *
 * They come from the app's manifest (`polaris.catalog.permissionDefs`) and are
 * registered with the dashboard when the app is; core's `Permission` names only
 * the built-in ones, so a key is handed over through here and checked at
 * runtime like any other. Client-safe: no import beyond a type.
 */

import type { Permission } from "@polaris/core";

export type FinancePermission = "finance.view" | "finance.manage" | "finance.purchases";

export function own(permission: FinancePermission): Permission {
    return permission as string as Permission;
}
