/**
 * How far an organization lets what it owns be shared beyond its own roster.
 *
 * One setting, four levels, modeled on Microsoft 365's external sharing. It is
 * defined here once so the screen that offers it, the server action that stores
 * it and every share action that obeys it read the same table - a second copy of
 * "who may be let in at this level" is a second copy that disagrees.
 *
 * Pure: no I/O. The server resolves who somebody is relative to the organization
 * (`SharingStanding`) and asks `sharingLevelAllows`; nothing here reads a row.
 */

import { z } from "zod";
import { DRIVE_GRANT_NOTE_MAX } from "./authz.js";

/**
 * From the most open to the most closed.
 *
 *  - `anyone`: anybody, including a link that needs no account.
 *  - `guests`: anybody who signs in. Links must ask for an account.
 *  - `existing`: only people already on the roster as a guest. Nobody new.
 *  - `members`: the roster, and nobody else.
 */
export const EXTERNAL_SHARING_LEVELS = ["anyone", "guests", "existing", "members"] as const;
export type ExternalSharingLevel = (typeof EXTERNAL_SHARING_LEVELS)[number];

/** What an organization that never chose is on: nothing is blocked. */
export const DEFAULT_EXTERNAL_SHARING_LEVEL: ExternalSharingLevel = "anyone";

export const externalSharingLevelSchema = z.enum(EXTERNAL_SHARING_LEVELS);

/** A stored value as a level. Anything unreadable is the default, never a lock-out. */
export function readExternalSharingLevel(stored: string | null | undefined): ExternalSharingLevel {
    const parsed = externalSharingLevelSchema.safeParse(stored);
    return parsed.success ? parsed.data : DEFAULT_EXTERNAL_SHARING_LEVEL;
}

/** Changing the level of one organization. */
export const setExternalSharingSchema = z.object({
    orgId: z.string().uuid(),
    level: externalSharingLevelSchema
});
export type SetExternalSharingInput = z.infer<typeof setExternalSharingSchema>;

/**
 * Who somebody is, measured from the organization that owns what is shared.
 *
 *  - `member`: its owner, or on the roster under a role that is not a guest.
 *  - `guest`: on the roster under the guest role and not suspended.
 *  - `outside`: everybody else - another account, a member of another
 *    organization, a suspended member.
 */
export type SharingStanding = "member" | "guest" | "outside";

/**
 * What kind of recipient a share reaches.
 *
 *  - `member` / `guest`: as `SharingStanding`.
 *  - `account`: an existing account, group or organization outside the roster.
 *  - `invite`: an address with no account yet.
 *  - `link_signed_in`: a link that asks for an account.
 *  - `link_anyone`: a link that asks for nothing.
 */
export type SharingAudience =
    | "member"
    | "guest"
    | "account"
    | "invite"
    | "link_signed_in"
    | "link_anyone";

/** The audience a person of this standing is, for the one table below. */
export function audienceOfStanding(standing: SharingStanding): SharingAudience {
    return standing === "outside" ? "account" : standing;
}

/** The audience of a link by whether opening it needs an account. */
export function audienceOfLink(requireLogin: boolean): SharingAudience {
    return requireLogin ? "link_signed_in" : "link_anyone";
}

/** Which levels let each audience in. The roster is let in at every level. */
const ALLOWED_AT: Readonly<Record<SharingAudience, readonly ExternalSharingLevel[]>> = {
    member: ["anyone", "guests", "existing", "members"],
    guest: ["anyone", "guests", "existing"],
    account: ["anyone", "guests"],
    invite: ["anyone", "guests"],
    link_signed_in: ["anyone", "guests"],
    link_anyone: ["anyone"]
};

/** Whether an organization at this level lets this audience reach what it owns. */
export function sharingLevelAllows(
    level: ExternalSharingLevel,
    audience: SharingAudience
): boolean {
    return ALLOWED_AT[audience].includes(level);
}

/** Whether the audience is outside the roster at all, so the share dialog says so. */
export function isOutsideAudience(audience: SharingAudience): boolean {
    return audience !== "member";
}

// ---------------------------------------------------------------------------
// Drive principals and presets
// ---------------------------------------------------------------------------

/** What a Drive grant can name: a person, a group, or a whole organization. */
export const DRIVE_PRINCIPAL_TYPES = ["user", "group", "org"] as const;
export type DrivePrincipalType = (typeof DRIVE_PRINCIPAL_TYPES)[number];

/** What one recipient may do with a shared item. */
export const DRIVE_SHARE_ROLE_NAMES = ["viewer", "contributor", "editor"] as const;
export type DriveShareRoleName = (typeof DRIVE_SHARE_ROLE_NAMES)[number];

/**
 * The three choices a shared folder is offered with. "They can add files" is the
 * contributor: it may open, copy and add, and may not rename or remove what is
 * there. "Work together" is the editor, which may do all of it - the common
 * exchange point both sides use. "Add files without seeing what others put there"
 * is a drop point, not a role, and is linked rather than rebuilt.
 */
export const DRIVE_SHARE_PRESETS = [
    { id: "view", role: "viewer" },
    { id: "add", role: "contributor" },
    { id: "together", role: "editor" }
] as const satisfies readonly { id: string; role: DriveShareRoleName }[];

/** The fewest characters that look for an organization. One letter is a directory. */
export const ORG_SHARE_SEARCH_MIN = 2;
export const ORG_SHARE_SEARCH_LIMIT = 8;

const shareCommon = {
    connectionId: z.string().min(1),
    path: z.string(),
    role: z.enum(DRIVE_SHARE_ROLE_NAMES),
    note: z.string().trim().max(DRIVE_GRANT_NOTE_MAX, "That note is too long").optional(),
    /** A date, as the browser's date field writes it. Empty means indefinite. */
    expiresAt: z.string().optional()
};

/** Sharing with a person, a group or an organization, by id. */
export const shareItemInputSchema = z.object({
    ...shareCommon,
    principalType: z.enum(DRIVE_PRINCIPAL_TYPES),
    principalId: z.string().uuid("Choose who to share it with")
});
export type ShareItemInput = z.infer<typeof shareItemInputSchema>;

/** Inviting an address that may have no account. Normalized like every address. */
export const inviteByEmailInputSchema = z.object({
    ...shareCommon,
    email: z.string().trim().toLowerCase().max(254).email("Enter a valid email")
});
export type InviteByEmailInput = z.infer<typeof inviteByEmailInputSchema>;

/** What the organization search sends while somebody types. */
export const orgShareSearchSchema = z.object({
    query: z.string().trim().min(ORG_SHARE_SEARCH_MIN).max(120)
});

/** One organization a search found, with only what is already public in its URL. */
export interface FoundOrg {
    readonly id: string;
    readonly name: string;
    readonly slug: string;
}
