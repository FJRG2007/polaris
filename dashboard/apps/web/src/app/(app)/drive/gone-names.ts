/** What stands for the name of an account, group or organization that was deleted
 *  and still has a share on record. */

import type { NamespaceKey } from "@/lib/i18n/types";
import type { DrivePrincipalType } from "@polaris/core";

export const GONE_KEYS = {
    user: "sharedItems.gonePerson",
    group: "sharedItems.goneGroup",
    org: "sharedItems.goneOrg"
} as const satisfies Record<DrivePrincipalType, NamespaceKey<"drive">>;
