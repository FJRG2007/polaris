/** The invite link a helper sends, and its countdown. Pure, for the tests. */

import type { SupportCode } from "@polaris/core/support-protocol";

/**
 * `<origin>/h?i=<invite>#<nine digits>`. The digits sit after `#`, which a
 * browser never sends to a server, so the secret half stays on the two computers.
 */
export function inviteLink(origin: string, invite: string, code: SupportCode): string {
    return `${origin}/h?i=${encodeURIComponent(invite)}#${code.rendezvous}${code.secret}`;
}

export function secondsLeft(until: number, now: number): number {
    return Math.max(0, Math.ceil((until - now) / 1000));
}
