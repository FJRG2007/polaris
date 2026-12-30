import { NextResponse } from "next/server";
import { redeemTerminalTicket } from "@/lib/terminal-service";
import { safeInternalKey } from "@/lib/remote-desktops-internal";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Internal-only endpoint the deploy terminal sidecar and the shell host call to
 * redeem a one-shot ticket. Both run outside the Next standalone bundle and so
 * cannot query Prisma themselves. A shared-secret header gates it - the auth
 * secret from the sidecar, the key on the shared volume from the shell host - so
 * it is not usable through the public proxy, and the ticket itself is still
 * short-lived and single-use.
 */
export async function POST(request: Request): Promise<Response> {
    if (!(await safeInternalKey(request))) return NextResponse.json({ error: "forbidden" }, { status: 403 });
    const body = (await request.json().catch(() => null)) as { token?: string } | null;
    // i18n-ignore read by a machine, not shown to a person
    if (!body?.token) return NextResponse.json({ error: "token required" }, { status: 400 });
    const ticket = await redeemTerminalTicket(body.token);
    // i18n-ignore read by a machine, not shown to a person
    if (!ticket) return NextResponse.json({ error: "invalid ticket" }, { status: 401 });
    return NextResponse.json(ticket);
}
