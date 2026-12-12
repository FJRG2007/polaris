/**
 * Device Bound Session Credentials registration (lib/session-risk/dbsc): the
 * browser posts a `dbsc+jwt` signed with the key its hardware just made, over
 * the challenge `/api/session/risk` handed it. A good one binds the session:
 * from here on its requests must carry the short-lived bound cookie only that
 * key can renew.
 */

import { prisma, type Prisma } from "@polaris/db";
import { recordAudit } from "@/lib/audit-service";
import { backgroundUser, resolveSession } from "@/lib/session";
import { challengeValid, newRiskId } from "@/lib/session-risk/keys";
import {
    DBSC_ATTRIBUTES,
    DBSC_WIRE_NAME,
    dbscSetCookie,
    requestTransport
} from "@/lib/session-risk/cookies";
import {
    DBSC_CHALLENGE_USE,
    publicJwk,
    sessionInstructions,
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
    if (!(await requestTransport()).https)
        return new Response(null, { status: 404, headers: HEADERS });
    if (!(await backgroundUser())) return new Response(null, { status: 401, headers: HEADERS });
    const session = await resolveSession();
    if (!session) return new Response(null, { status: 401, headers: HEADERS });
    const proof = verifyDbscProof(sfString(request.headers.get("secure-session-response")), null);
    if (!proof?.jwk || !challengeValid(session.sessionId, DBSC_CHALLENGE_USE, proof.challenge))
        return new Response(null, { status: 400, headers: HEADERS });
    const dbscId = newRiskId();
    const bound = await prisma.sessionRisk.updateMany({
        where: { sessionId: session.sessionId, userId: session.id, dbscId: null },
        data: {
            dbscId,
            dbscKey: publicJwk(proof.jwk) as Prisma.InputJsonValue,
            dbscOverdueSince: null
        }
    });
    if (bound.count === 0) return new Response(null, { status: 409, headers: HEADERS });
    await recordAudit({
        actorId: session.id,
        action: "account.session.device-bound",
        targetType: "session",
        targetId: session.sessionId,
        metadata: { via: "dbsc", alg: proof.alg }
    });
    const headers = new Headers(HEADERS);
    headers.set("content-type", "application/json");
    headers.append("set-cookie", dbscSetCookie(session.sessionId, dbscId));
    return new Response(
        JSON.stringify(sessionInstructions(dbscId, DBSC_WIRE_NAME, DBSC_ATTRIBUTES)),
        {
            status: 200,
            headers
        }
    );
}
