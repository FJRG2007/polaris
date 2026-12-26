/**
 * Why Polaris ended a session, kept for the browser that held it.
 *
 * The session guard ends a session on whichever request finds the reason - and
 * that is as often a stream, a poll, a prefetch or a background fetch as it is a
 * page load. Those answers never reach the address bar, so the `?blocked=1` the
 * guard sent went nowhere, the session row was already gone, and the next page
 * load landed on a plain sign-in screen. The account had silently vanished from
 * the chooser, and nobody could say why.
 *
 * So the reason is written where the next visit can find it: a row keyed by a
 * hash of the ended session's token. The browser keeps presenting that token -
 * in the session cookie, and in the multi-session cookie named after it - after
 * the session is gone, and only that browser holds it. When a server action is
 * about to clear those cookies, the hashes it would lose are carried over to one
 * cookie of their own (`ENDED_COOKIE`), so the notice outlives the cleanup.
 *
 * What a row says is the reason's category, never the rule behind it: the sign-in
 * page is public. Which rule it was is in the owner's own activity.
 */

import { prisma } from "@polaris/db";
import { createHash } from "node:crypto";
import { parseCookies } from "better-auth/cookies";
import { presentedSessionTokens } from "@polaris/auth";

/** Every reason the guard ends a session for. */
export const ENDED_REASONS = [
    "banned",
    "lockdown",
    "expired",
    "blocked",
    "compromised",
    "denied",
    // Signed out to make room for a newer sign-in under the signed-in cap.
    "replaced",
    // A sign-in from a device the account never used, under a rule that refuses one.
    "new-device",
    // The browser kept presenting an outdated copy of its rotating cookie.
    "stale",
    // The browser kept being sent round between screens.
    "loop"
] as const;
export type EndedReason = (typeof ENDED_REASONS)[number];

/** How long a browser is told why it was signed out, if nobody dismisses it. */
export const ENDED_TTL_MS = 30 * 24 * 60 * 60 * 1000;

/** The cookie the hashes are carried in once their own cookies are cleared. */
export const ENDED_COOKIE = "polaris.ended";

/** How many hashes that cookie carries: a browser holds at most five accounts. */
const ENDED_COOKIE_MAX = 10;

const DIGEST = /^[0-9a-f]{64}$/;

/** The key a token's record is stored under. Lowercased, as the multi-session
 *  cookie spells it, so either cookie finds the same row. */
export function endedDigest(token: string): string {
    return createHash("sha256").update(token.toLowerCase()).digest("hex");
}

export function isEndedReason(value: string): value is EndedReason {
    return (ENDED_REASONS as readonly string[]).includes(value);
}

/**
 * Remember why `sessionId` ended. Called by whoever deleted the row, once. A
 * failure here is logged and swallowed: the session is already over, and a
 * notice that could not be written must not turn the refusal into an error.
 */
export async function recordEndedSession(input: {
    token: string;
    userId: string;
    sessionId: string;
    reason: EndedReason;
}): Promise<void> {
    const tokenHash = endedDigest(input.token);
    try {
        await prisma.endedSession.upsert({
            where: { tokenHash },
            create: {
                tokenHash,
                userId: input.userId,
                sessionId: input.sessionId,
                reason: input.reason
            },
            update: { reason: input.reason, endedAt: new Date() }
        });
        // Swept here rather than on a schedule: sessions end rarely, and the
        // index on endedAt makes this one bounded statement.
        await prisma.endedSession.deleteMany({
            where: { endedAt: { lt: new Date(Date.now() - ENDED_TTL_MS) } }
        });
    } catch (error) {
        console.error("polaris: could not record why a session ended:", error);
    }
}

/** The hashes the ended cookie carries, whatever was written into it. */
export function endedCookieDigests(value: string | null | undefined): string[] {
    if (!value) return [];
    return Array.from(new Set(value.split(".").filter((entry) => DIGEST.test(entry)))).slice(
        0,
        ENDED_COOKIE_MAX
    );
}

/** The ended cookie's value for `digests`, newest first, capped. */
export function endedCookieValue(digests: readonly string[]): string {
    return Array.from(new Set(digests.filter((entry) => DIGEST.test(entry))))
        .slice(0, ENDED_COOKIE_MAX)
        .join(".");
}

/**
 * Every hash this browser can name a record by: the tokens in its session
 * cookies, and the ones the ended cookie carried over. `active` is the session
 * cookie's own, which is the session the person at the screen was using.
 */
export function presentedDigests(
    cookieHeader: string | null,
    sessionCookie: string
): { digests: string[]; active: string | null } {
    const jar = parseCookies(cookieHeader ?? "");
    const activeCookie = jar.get(sessionCookie);
    const active = activeCookie
        ? (presentedSessionTokens(`${sessionCookie}=${activeCookie}`, sessionCookie)[0] ?? null)
        : null;
    const digests = presentedSessionTokens(cookieHeader, sessionCookie).map(endedDigest);
    return {
        digests: Array.from(new Set([...digests, ...endedCookieDigests(jar.get(ENDED_COOKIE))])),
        active: active ? endedDigest(active) : null
    };
}

/** One account this browser was signed out of, as the sign-in page may show it. */
export interface EndedAccount {
    /** The ended session's id: what the page hands back to dismiss it. */
    readonly id: string;
    readonly userId: string;
    readonly name: string;
    readonly email: string;
    readonly reason: EndedReason;
    readonly endedAt: string;
}

/**
 * The accounts this browser was signed out of by Polaris, newest first, one per
 * account, leaving out the ones it is signed in to again. The active session's
 * own record leads, since that is the session the person was using.
 *
 * Records for an account that is live here again are deleted on the way: they
 * have been answered, and must not resurface the next time it signs out.
 */
export async function endedAccounts(
    presented: { digests: readonly string[]; active: string | null },
    liveUserIds: readonly string[]
): Promise<EndedAccount[]> {
    if (presented.digests.length === 0) return [];
    const rows = await prisma.endedSession.findMany({
        where: {
            tokenHash: { in: [...presented.digests] },
            endedAt: { gte: new Date(Date.now() - ENDED_TTL_MS) }
        },
        select: {
            tokenHash: true,
            sessionId: true,
            userId: true,
            reason: true,
            endedAt: true,
            user: { select: { name: true, email: true } }
        },
        orderBy: { endedAt: "desc" },
        take: ENDED_COOKIE_MAX
    });
    const live = new Set(liveUserIds);
    const answered = rows.filter((row) => live.has(row.userId)).map((row) => row.tokenHash);
    if (answered.length > 0) {
        await prisma.endedSession
            .deleteMany({ where: { tokenHash: { in: answered } } })
            .catch(() => undefined);
    }
    const ordered = [
        ...rows.filter((row) => row.tokenHash === presented.active),
        ...rows.filter((row) => row.tokenHash !== presented.active)
    ];
    const seen = new Set<string>();
    const accounts: EndedAccount[] = [];
    for (const row of ordered) {
        if (live.has(row.userId) || seen.has(row.userId) || !isEndedReason(row.reason)) continue;
        seen.add(row.userId);
        accounts.push({
            id: row.sessionId,
            userId: row.userId,
            name: row.user.name,
            email: row.user.email,
            reason: row.reason,
            endedAt: row.endedAt.toISOString()
        });
    }
    return accounts;
}

/** Which of `digests` name a record still worth showing. */
export async function recordedDigests(digests: readonly string[]): Promise<string[]> {
    if (digests.length === 0) return [];
    const rows = await prisma.endedSession.findMany({
        where: {
            tokenHash: { in: [...digests] },
            endedAt: { gte: new Date(Date.now() - ENDED_TTL_MS) }
        },
        select: { tokenHash: true },
        take: ENDED_COOKIE_MAX
    });
    return rows.map((row) => row.tokenHash);
}

/**
 * Forget the record of `sessionId`, if this browser presents its token. Answers
 * the hash it was stored under, so the caller can drop it from the cookies, or
 * null when this browser holds no such record.
 */
export async function dismissEndedSession(
    digests: readonly string[],
    sessionId: string
): Promise<string | null> {
    if (digests.length === 0) return null;
    const row = await prisma.endedSession.findFirst({
        where: { sessionId, tokenHash: { in: [...digests] } },
        select: { tokenHash: true }
    });
    if (!row) return null;
    await prisma.endedSession.deleteMany({ where: { tokenHash: row.tokenHash } });
    return row.tokenHash;
}
