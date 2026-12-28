/**
 * What an invitation to a guest network allows at a given moment. Pure, so the
 * portal that enforces it and the screen that shows it read one rule.
 */

import type { PortalAccess } from "./schema";

export interface InviteWindow {
    readonly startsAt: Date;
    readonly endsAt: Date | null;
    readonly revokedAt: Date | null;
}

/**
 * Whether an account may get in, and until when. An invitation governs its account
 * whatever the network lets others do: before it starts, after it ends or once
 * revoked, the answer is no. Without one, only an invited-only network says no.
 */
export function inviteStanding(
    invite: InviteWindow | null,
    access: PortalAccess,
    now: Date
): { readonly allowed: boolean; readonly until: Date | null } {
    if (!invite) return { allowed: access !== "invited", until: null };
    const open =
        invite.revokedAt === null &&
        invite.startsAt.getTime() <= now.getTime() &&
        (invite.endsAt === null || invite.endsAt.getTime() > now.getTime());
    return { allowed: open, until: open ? invite.endsAt : null };
}

export const INVITE_STATUSES = ["invited", "pending", "connected", "ended", "revoked"] as const;
export type InviteStatus = (typeof INVITE_STATUSES)[number];

/** `pending`: the window has not opened. `invited`: it is open and nobody has signed in yet. */
export function inviteStatus(invite: InviteWindow, connected: boolean, now: Date): InviteStatus {
    if (invite.revokedAt !== null) return "revoked";
    if (invite.endsAt !== null && invite.endsAt.getTime() <= now.getTime()) return "ended";
    if (invite.startsAt.getTime() > now.getTime()) return "pending";
    return connected ? "connected" : "invited";
}

/** The minutes a session may run: the network's own limit, cut at the end of the invitation. */
export function sessionLimit(minutes: number | null, until: Date | null, now: Date): number | null {
    if (until === null) return minutes;
    const left = Math.max(1, Math.ceil((until.getTime() - now.getTime()) / 60_000));
    return minutes === null ? left : Math.min(minutes, left);
}
