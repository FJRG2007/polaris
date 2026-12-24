/**
 * The Polaris phone app proves the session it is signed in with is on this
 * phone.
 *
 * GET hands out a challenge for this account; POST takes it back signed with
 * the phone's own key (`device-proof`), registered to the account beforehand.
 * The proof is recorded on the session making the request, and from then on
 * that session counts as a device the account trusts - for a location rule that
 * lets a VPN through only on a trusted device - while the key stays the
 * account's. A browser tab with the same cookie has no key, and a user-agent
 * saying "Polaris Mobile" is never read.
 *
 * The app asks in the background; nothing here is shown to anyone, so a refusal
 * is a code, not a sentence.
 */

import { prisma } from "@polaris/db";
import { apiUser } from "@/lib/api-session";
import { recordAudit } from "@/lib/audit-service";
import { rateLimit } from "@/lib/rate-limit-service";
import { deviceChallenge, deviceProofSchema, DeviceProofRefused, deviceUsed, proveDevice } from "@/lib/mobile/device-proof";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const NO_STORE = { "Cache-Control": "no-store" } as const;
/** What the phone signs beside the challenge. The challenge names the account;
 *  the session is the one the proof arrives on. */
const SESSION_DEVICE_TARGET = "session";

export async function GET(): Promise<Response> {
    const user = await apiUser();
    if (user instanceof Response) return user;
    return Response.json(
        { challenge: deviceChallenge("session-device", SESSION_DEVICE_TARGET, user.id) },
        { headers: NO_STORE }
    );
}

export async function POST(request: Request): Promise<Response> {
    const user = await apiUser();
    if (user instanceof Response) return user;
    // An administrator looking at Polaris as somebody else is on their own
    // session, not that person's phone.
    if (user.viewingAs) return Response.json({ error: "viewingAs" }, { status: 403, headers: NO_STORE });
    const proof = deviceProofSchema.safeParse(await request.json().catch(() => null));
    if (!proof.success) return Response.json({ error: "invalid" }, { status: 400, headers: NO_STORE });
    const allowed = await rateLimit(`mobile-session-device:${user.id}`, 20, 60_000);
    if (!allowed.ok) return Response.json({ error: "tooMany" }, { status: 429, headers: NO_STORE });
    let keyId: string;
    try {
        keyId = await proveDevice(user.id, "session-device", SESSION_DEVICE_TARGET, proof.data);
    } catch (error) {
        if (error instanceof DeviceProofRefused) {
            return Response.json({ error: error.reason }, { status: 403, headers: NO_STORE });
        }
        throw error;
    }
    const { count } = await prisma.sessionState.updateMany({
        where: { sessionId: user.sessionId, userId: user.id, OR: [{ mobileKeyId: null }, { mobileKeyId: { not: keyId } }] },
        data: { mobileKeyId: keyId }
    });
    await deviceUsed(keyId);
    if (count > 0) {
        await recordAudit({
            actorId: user.id,
            action: "account.session.phone-proven",
            targetType: "session",
            targetId: user.sessionId
        });
    }
    return new Response(null, { status: 204, headers: NO_STORE });
}
