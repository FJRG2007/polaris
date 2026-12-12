/**
 * Whether one membership carries an organization permission, answered from rows
 * a caller's own query already fetched - its role's grants with the member's own
 * overrides on top, and nothing while suspended - so a screen that resolves one
 * space per row does not pay a second round trip per row. The same answer
 * `resolveOrgAccess` gives.
 */

import * as core from "@polaris/core";

/** What a caller selects on `members` (narrowed to one account) to ask this. */
export const MEMBER_GRANT_SELECT = {
    role: true,
    restricted: true,
    suspendedAt: true,
    permissions: { select: { permission: true, effect: true } }
} as const;

export interface MemberGrantRows {
    readonly members: readonly {
        role: string;
        suspendedAt?: Date | null;
        permissions?: readonly { permission: string; effect: string }[];
    }[];
    readonly roles: readonly { slug: string; permissions: string }[];
}

/** The overrides of a membership row, the malformed ones dropped. Missing (an
 *  older caller's select) reads as none. */
export function overridesOf(row: {
    permissions?: readonly { permission: string; effect: string }[];
}): core.OrgPermissionOverride[] {
    return (row.permissions ?? []).flatMap((one) =>
        one.effect === "allow" || one.effect === "deny"
            ? [{ permission: one.permission, effect: one.effect }]
            : []
    );
}

/** What a member holds: nothing while suspended, else their role's grants with
 *  their own overrides on top (see `core.applyOrgOverrides`). */
export function memberHolds(
    rolePermissions: readonly string[],
    row: {
        suspendedAt?: Date | null;
        permissions?: readonly { permission: string; effect: string }[];
    }
): readonly string[] {
    if (row.suspendedAt) return [];
    return core.applyOrgOverrides(rolePermissions, overridesOf(row), core.knownOrgPermissions());
}

/** A membership naming a role no row answers for falls back to what that slug
 *  has always meant; a row nobody can read grants nothing. */
export function orgMemberGrants(org: MemberGrantRows, permission: core.OrgPermission): boolean {
    const member = org.members[0];
    if (!member?.role || member.suspendedAt) return false;
    const row = org.roles.find((role) => role.slug === member.role);
    let granted: string[];
    if (!row) granted = [...(core.ORG_SYSTEM_ROLES[member.role]?.permissions ?? [])];
    else {
        try {
            const parsed: unknown = JSON.parse(row.permissions);
            if (!Array.isArray(parsed)) return false;
            granted = parsed.filter((value): value is string => typeof value === "string");
        } catch {
            return false;
        }
    }
    return core.hasOrgPermission(memberHolds(granted, member), permission);
}
