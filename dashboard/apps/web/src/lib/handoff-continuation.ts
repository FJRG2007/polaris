/**
 * Which sessions are a signed-in tab carried to another address of this same
 * Polaris (`/api/instance/handoff/redeem`), rather than somebody signing in.
 *
 * The sign-in note (`noteMovedSignIn`) is kept per account, so on its own it says
 * "the next session of this account to show up was a move" - and the next one to
 * show up could be somebody else's password sign-in that happened at the same
 * moment. A continuation must never silence a real sign-in's alert, so the redeem
 * also leaves this mark on the one session it created, and the session guard only
 * treats a session as a continuation when both agree.
 *
 * Kept in the counter table the redeem already uses for its single-use nonces, so
 * no schema change is involved; the row expires on its own if the session never
 * makes its first request.
 */

import { prisma } from "@polaris/db";

/** As long as the sign-in note stays collectable (`NOTE_TTL_MS` in @polaris/auth). */
const CONTINUATION_TTL_MS = 15 * 60_000;

function key(sessionId: string): string {
    return `handoff-session:${sessionId}`;
}

/** Mark `sessionId` as a session the redeem created from a ticket. Never throws:
 *  without the mark the session is announced as a sign-in, which is the safe side. */
export async function markContinuation(sessionId: string, now: number = Date.now()): Promise<void> {
    await prisma.rateLimitCounter
        .create({
            data: {
                key: key(sessionId),
                count: 1,
                windowStart: new Date(now),
                expiresAt: new Date(now + CONTINUATION_TTL_MS)
            }
        })
        .catch((error: unknown) => console.error("[instance-handoff] continuation not marked", error));
}

/** Whether `sessionId` carries the mark, spending it. Once per session; false on
 *  any failure, an expired mark, or no mark at all. */
export async function takeContinuation(sessionId: string, now: number = Date.now()): Promise<boolean> {
    try {
        const taken = await prisma.rateLimitCounter.deleteMany({
            where: { key: key(sessionId), expiresAt: { gt: new Date(now) } }
        });
        return taken.count === 1;
    } catch {
        return false;
    }
}
