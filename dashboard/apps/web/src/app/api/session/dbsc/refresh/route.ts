/**
 * Device Bound Session Credentials refresh (lib/session-risk/dbsc): the browser
 * holds a request whose bound cookie lapsed and posts a proof signed with the
 * session's hardware key. A proof over a live challenge gets a new cookie; none,
 * or a stale one, gets 403 with a fresh `Secure-Session-Challenge`, which the
 * browser signs and retries. A session that is gone is told to stop (401).
 *
 * Read without the session guard on purpose: this request exists to restore the
 * cookie the guard checks, and every request it unblocks is guarded as usual.
 */

import { prisma } from "@polaris/db";
import { resolveSession } from "@/lib/session";
import { dbscSetCookie } from "@/lib/session-risk/cookies";
import { challengeValid, issueChallenge, sameText } from "@/lib/session-risk/keys";
import {
    DBSC_CHALLENGE_USE,
    challengeHeader,
    parseStoredJwk,
    sfString,
    verifyDbscProof
} from "@/lib/session-risk/dbsc";

// enigma:allow-unlimited-auth - nothing here is guessable: every call already
// needs a signed-in session, and what it checks is a challenge MAC under a server
// key plus a signature by a key the browser holds, not a secret a person typed.
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const HEADERS = { "cache-control": "no-store", "x-frame-options": "DENY" };

export async function POST(request: Request): Promise<Response> {
    const session = await resolveSession();
    if (!session) return new Response(null, { status: 401, headers: HEADERS });
    const risk = await prisma.sessionRisk.findUnique({
        where: { sessionId: session.sessionId },
        select: { userId: true, dbscId: true, dbscKey: true }
    });
    const claimed = sfString(request.headers.get("sec-secure-session-id"));
    const key = parseStoredJwk(risk?.dbscKey);
    if (
        !risk?.dbscId ||
        !key ||
        risk.userId !== session.id ||
        !claimed ||
        !sameText(claimed, risk.dbscId)
    )
        return new Response(null, { status: 401, headers: HEADERS });
    const proof = verifyDbscProof(sfString(request.headers.get("secure-session-response")), key);
    if (!proof || !challengeValid(session.sessionId, DBSC_CHALLENGE_USE, proof.challenge)) {
        const headers = new Headers(HEADERS);
        headers.set(
            "Secure-Session-Challenge",
            challengeHeader(issueChallenge(session.sessionId, DBSC_CHALLENGE_USE), risk.dbscId)
        );
        return new Response(null, { status: 403, headers });
    }
    await prisma.sessionRisk.updateMany({
        where: { sessionId: session.sessionId },
        data: { dbscOverdueSince: null }
    });
    const headers = new Headers(HEADERS);
    headers.append("set-cookie", dbscSetCookie(session.sessionId, risk.dbscId));
    return new Response(null, { status: 200, headers });
}
