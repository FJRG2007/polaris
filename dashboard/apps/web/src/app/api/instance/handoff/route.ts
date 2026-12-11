/**
 * Tickets that carry this session to the other addresses of this Polaris
 * (`lib/instance-handoff`). Asked by a signed-in tab while the domain answers;
 * one ticket per https alternate, each usable once, on that address only.
 */

import { NextResponse } from "next/server";
import { guardedUser } from "@/lib/session";
import { rateLimit } from "@/lib/rate-limit-service";
import { requestOrigin } from "@/lib/domain-service";
import { ensureInstanceIdentity, instanceAddresses } from "@/lib/instance-identity";
import { handoffKey, handoffTargets, mintTicket } from "@/lib/instance-handoff";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const LIMIT = 30;
const WINDOW_MS = 60 * 60_000;

export async function POST(request: Request): Promise<Response> {
    const user = await guardedUser();
    if (!user) return NextResponse.json({ error: "Sign in first." }, { status: 401 });
    // An administrator viewing as somebody else carries their own session, not
    // the account on screen: no ticket names the one for the other.
    if (user.viewingAs) return NextResponse.json({ tickets: {} }, { headers: { "cache-control": "no-store" } });
    const limited = await rateLimit(`handoff-mint:${user.sessionId}`, LIMIT, WINDOW_MS);
    if (!limited.ok) return NextResponse.json({ error: "Too many requests." }, { status: 429 });
    const identity = await ensureInstanceIdentity();
    if (!identity) return NextResponse.json({ tickets: {} }, { headers: { "cache-control": "no-store" } });
    const key = handoffKey(identity.privateKey);
    const targets = handoffTargets(await instanceAddresses(), requestOrigin(request));
    const tickets: Record<string, { ticket: string; expiresAt: number }> = {};
    for (const origin of targets) {
        tickets[origin] = mintTicket(key, { userId: user.id, sessionId: user.sessionId, origin });
    }
    return NextResponse.json({ tickets }, { headers: { "cache-control": "no-store" } });
}
