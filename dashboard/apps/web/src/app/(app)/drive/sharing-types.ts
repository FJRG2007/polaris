/**
 * Client-safe shapes for the sharing dialog. Kept out of the "use server"
 * actions module, which may only export async functions, so the actions and the
 * client component can share one definition.
 */

import type { PendingInvite } from "@/lib/drive-invites";
import type { DriveShareRole, SharePerson } from "@/lib/drive-sharing";
import type { DrivePrincipalType, ExternalSharingLevel } from "@polaris/core";

/** One principal who currently holds an item, as the dialog lists them. */
export interface ItemShare {
    readonly grantId: string;
    readonly type: DrivePrincipalType;
    readonly id: string;
    readonly name: string;
    readonly role: DriveShareRole | "custom";
    /** ISO string, or null when the share does not lapse. */
    readonly expiresAt: string | null;
    /** The owning organization's sharing level currently shuts this out. The
     *  share is kept, and works again when the level is loosened. */
    readonly blocked: boolean;
}

/**
 * Which organization's rules govern what is being shared, so the dialog can say
 * "outside your organization" and switch off what the level forbids. Null orgId:
 * a drive nothing governs (somebody's own), where nothing is switched off.
 */
export interface ShareContext {
    readonly orgId: string | null;
    readonly orgName: string | null;
    readonly level: ExternalSharingLevel;
}

/** What picking this recipient means under the owning organization's level. Both
 *  absent on a drive nothing governs. */
export interface RecipientStanding {
    /** Sharing with them leaves the organization. */
    readonly outside?: boolean;
    /** Why they cannot be picked, in words, when the level refuses them. */
    readonly unavailable?: string;
}

/** A person the dialog's search offers. */
export interface OfferedPerson extends RecipientStanding {
    readonly id: string;
    readonly name: string;
}

/** A group the dialog offers. */
export type OfferedGroup = SharePerson & RecipientStanding;

export type { PendingInvite };
