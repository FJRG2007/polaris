/**
 * Who holds a provider key: an account, an organization, or the deployment.
 *
 * Three owners share one table (`UserModelKey`, and `ModelKeyStrategy` for how
 * calls spread over them). An account's rows carry its user id; an
 * organization's carry the organization and no user; the deployment's carry
 * neither. Every read and write of an owner's rows goes through `ownerWhere` /
 * `ownerData`, so "the deployment's" can never quietly include an
 * organization's rows, nor one organization's rows another's.
 *
 * Pure and client-safe.
 */

/** An organization as a key owner. */
export interface OrgKeyOwner {
    readonly orgId: string;
}

/** Whose keys a call is about: an account (its user id), an organization, or
 *  the deployment itself (null). */
export type KeyOwner = string | null | OrgKeyOwner;

/** One owner whose keys alone a choice may spend: the person's own, or the
 *  organization's they act for. What a providers table's Test sets, so a key
 *  of another owner never answers in its place. Here rather than in
 *  `polar/shared` so the key store can name it without loading Polar's
 *  client schemas and everything they import. */
export const KEY_OWNER_SCOPES = ["account", "org"] as const;
export type KeyOwnerScope = (typeof KEY_OWNER_SCOPES)[number];

/** The deployment's own keys, which belong to no account and outlive all of
 *  them. Named rather than written as a bare null at every call site, because
 *  "the instance" is the thing being said. */
export const INSTANCE = null;

/** An organization's keys. */
export function orgKeyOwner(orgId: string): OrgKeyOwner {
    return { orgId };
}

/** Whether this owner is an organization. */
export function isOrgOwner(owner: KeyOwner): owner is OrgKeyOwner {
    return owner !== null && typeof owner === "object";
}

/** The filter that selects exactly this owner's rows. */
export function ownerWhere(owner: KeyOwner): { userId: string | null; orgId?: string | null } {
    if (owner === null) return { userId: null, orgId: null };
    if (typeof owner === "string") return { userId: owner };
    return { userId: null, orgId: owner.orgId };
}

/** The columns a new row of this owner's is written with. */
export function ownerData(owner: KeyOwner): { userId: string | null; orgId: string | null } {
    if (owner === null) return { userId: null, orgId: null };
    if (typeof owner === "string") return { userId: owner, orgId: null };
    return { userId: null, orgId: owner.orgId };
}

/** A stable string for this owner, for in-process caches and turn counters. */
export function ownerTag(owner: KeyOwner): string {
    if (owner === null) return "instance";
    if (typeof owner === "string") return owner;
    return `org:${owner.orgId}`;
}
