/**
 * Who holds a permission, as the app host offers it.
 *
 * The host loads each service from a module of the dashboard's own on first
 * use, so the package's lookup is offered through this one.
 */

import type { Permission } from "@polaris/core";
import * as authz from "@polaris/auth";

/** Every account that holds `permission` now. */
export async function usersWithPermission(permission: Permission): Promise<string[]> {
    return authz.usersWithPermission(permission);
}
