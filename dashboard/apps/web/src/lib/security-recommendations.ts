/**
 * What the Security page suggests doing next, worked out from what the page
 * already loaded - no query of its own.
 *
 * Pure so it can be asserted: each item names where its fix is, and an account
 * that has done everything gets an empty list rather than a card of praise.
 */

/** Sessions quiet for this long are worth a look: nobody is using them, so a
 *  stolen one would not be noticed either. */
export const STALE_SESSION_DAYS = 30;

const DAY_MS = 24 * 60 * 60 * 1000;

export type RecommendationKind =
    | "stale-sessions"
    | "second-factor"
    | "passkey"
    | "backup-codes"
    | "successor"
    | "advanced";

export interface Recommendation {
    kind: RecommendationKind;
    /** Where the fix is. */
    href: string;
    /** How many things it is about, where that is a number (old sessions). */
    count?: number;
}

export interface RecommendationInput {
    sessions: readonly { current: boolean; lastSeenAt: string }[];
    passkeys: number;
    twoFactorEnabled: boolean;
    backupCodesRemaining: number;
    hasSuccessor: boolean;
    advancedEnrolled: boolean;
    /** Passkeys advanced protection needs before it can be turned on. */
    advancedMinPasskeys: number;
    now?: number;
}

/** The suggestions for this account, most urgent first. */
export function securityRecommendations(input: RecommendationInput): Recommendation[] {
    const now = input.now ?? Date.now();
    const list: Recommendation[] = [];
    const stale = input.sessions.filter(
        (session) =>
            !session.current && now - new Date(session.lastSeenAt).getTime() >= STALE_SESSION_DAYS * DAY_MS
    ).length;
    if (stale > 0) list.push({ kind: "stale-sessions", href: "/account/sessions", count: stale });
    if (!input.twoFactorEnabled && input.passkeys === 0) {
        list.push({ kind: "second-factor", href: "/account/security/two-factor" });
    }
    if (input.passkeys === 0) list.push({ kind: "passkey", href: "/account/security/passkeys" });
    if (input.twoFactorEnabled && input.backupCodesRemaining === 0) {
        list.push({ kind: "backup-codes", href: "/account/security/two-factor" });
    }
    if (!input.hasSuccessor) list.push({ kind: "successor", href: "/account/security/recovery" });
    if (!input.advancedEnrolled && input.passkeys >= input.advancedMinPasskeys) {
        list.push({ kind: "advanced", href: "/account/security#advanced" });
    }
    return list;
}
