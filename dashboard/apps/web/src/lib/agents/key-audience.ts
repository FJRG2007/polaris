/**
 * Who may spend a deployment or organization provider key ("Available to").
 *
 * Stored on the key as stringified JSON (`UserModelKey.audience`). Empty - the
 * column's default, and what every key stored before this reads - is everyone.
 * Otherwise a person is admitted when they are in any listed group, hold any
 * listed role, are on any listed team, or hold any listed role in the key's
 * organization. An organization's owner is always admitted to its keys; a
 * restricted or suspended member only when their role is listed by name.
 *
 * Groups and roles are the deployment's (Management > Users); teams and
 * organization roles belong to one organization. A deployment key may list
 * groups, roles and teams; an organization key lists its own teams and roles.
 * The write checks every id against its owner (`key-audience-read.ts`).
 *
 * A stored value that no longer reads admits nobody: a key whose restriction
 * cannot be read must not fall open to everyone.
 *
 * Pure and client-safe.
 */

import { z } from "zod";

/** Most entries one list may hold; far past any real restriction. */
export const AUDIENCE_LIST_MOST = 100;

const ids = z.array(z.string().trim().uuid()).max(AUDIENCE_LIST_MOST);

export const keyAudienceSchema = z.object({
    groups: ids.default([]),
    roles: ids.default([]),
    teams: ids.default([]),
    orgRoles: z
        .array(z.string().trim().min(1).max(64))
        .max(AUDIENCE_LIST_MOST)
        .default([])
});

/** A key's audience. Every list empty is everyone. */
export type KeyAudience = z.infer<typeof keyAudienceSchema>;

export const EVERYONE: KeyAudience = { groups: [], roles: [], teams: [], orgRoles: [] };

/** Whether an audience lets everybody in. */
export function isEveryone(audience: KeyAudience): boolean {
    return (
        audience.groups.length === 0 &&
        audience.roles.length === 0 &&
        audience.teams.length === 0 &&
        audience.orgRoles.length === 0
    );
}

/** The audience a stored value holds; null when it does not read, which admits
 *  nobody. */
export function readAudience(stored: string | null | undefined): KeyAudience | null {
    if (!stored) return EVERYONE;
    try {
        const parsed = keyAudienceSchema.safeParse(JSON.parse(stored));
        return parsed.success ? dedupe(parsed.data) : null;
    } catch {
        return null;
    }
}

/** The stored form: "" for everyone, sorted and deduplicated otherwise, so the
 *  same restriction always stores as the same string. */
export function storeAudience(audience: KeyAudience): string {
    const clean = dedupe(audience);
    return isEveryone(clean) ? "" : JSON.stringify(clean);
}

function dedupe(audience: KeyAudience): KeyAudience {
    const list = (values: readonly string[]) => [...new Set(values)].sort();
    return {
        groups: list(audience.groups),
        roles: list(audience.roles),
        teams: list(audience.teams),
        orgRoles: list(audience.orgRoles)
    };
}

/** What one person is a member of, read once per call (`membershipOf`). */
export interface Membership {
    groups: ReadonlySet<string>;
    roles: ReadonlySet<string>;
    teams: ReadonlySet<string>;
    /** Their role slug in each organization they are on, by organization id. */
    orgRoles: ReadonlyMap<string, string>;
    /** The organizations they own. */
    ownedOrgs: ReadonlySet<string>;
    /** The organizations where their role is restricted or suspended. */
    restrictedOrgs: ReadonlySet<string>;
}

/**
 * Whether a key with this stored audience may be spent by this person. `orgId`
 * is the organization that owns the key, or null for the deployment's.
 */
export function audienceAdmits(
    stored: string | null | undefined,
    member: Membership,
    orgId: string | null
): boolean {
    const audience = readAudience(stored);
    if (audience === null) return false;
    if (orgId && member.ownedOrgs.has(orgId)) return true;
    // A restricted or suspended member reaches nothing of the organization's
    // that was not granted to them by name: only a listed role of theirs.
    if (orgId && member.restrictedOrgs.has(orgId)) {
        const role = member.orgRoles.get(orgId);
        return role !== undefined && audience.orgRoles.includes(role);
    }
    if (isEveryone(audience)) return true;
    if (audience.groups.some((id) => member.groups.has(id))) return true;
    if (audience.roles.some((id) => member.roles.has(id))) return true;
    if (audience.teams.some((id) => member.teams.has(id))) return true;
    if (orgId) {
        const role = member.orgRoles.get(orgId);
        if (role && audience.orgRoles.includes(role)) return true;
    }
    return false;
}
