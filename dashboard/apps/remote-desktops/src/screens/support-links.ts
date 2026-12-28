/** The invite link a helper sends, and its countdown. Pure, for the tests. */

import { parseSupportCode, type SupportCode } from "@polaris/core/support-protocol";

/**
 * `<origin>/h?i=<invite>#<nine digits>`. The digits sit after `#`, which a
 * browser never sends to a server, so the secret half stays on the two computers.
 */
export function inviteLink(origin: string, invite: string, code: SupportCode): string {
    return `${origin}/h?i=${encodeURIComponent(invite)}#${code.rendezvous}${code.secret}`;
}

/** The code a helper was sent, after `#`: the screen connects with it at once. */
export function helpJoinDigits(hash: string): SupportCode | null {
    return parseSupportCode(hash.replace(/^#/, ""));
}

/** How long the one look for the public address may take. */
const REACH_MS = 3_000;

/**
 * The address a copied link is built on. The public one, unless this tab is on
 * another https address and the public one does not answer (the network has no
 * way out): then the address this tab is on, which is known to work here.
 * Looked at once per code, never retried.
 */
export async function shareOrigin(
    appUrl: string,
    here: string,
    probe: (url: string, init: RequestInit) => Promise<unknown> = (url, init) => fetch(url, init)
): Promise<string> {
    if (!here.startsWith("https:") || new URL(appUrl).origin === here) return appUrl;
    try {
        await probe(`${appUrl}/api/instance`, {
            mode: "no-cors",
            cache: "no-store",
            credentials: "omit",
            signal: AbortSignal.timeout(REACH_MS)
        });
        return appUrl;
    } catch {
        return here;
    }
}

export function secondsLeft(until: number, now: number): number {
    return Math.max(0, Math.ceil((until - now) / 1000));
}
