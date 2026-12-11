import { z } from "zod";
import { NextResponse } from "next/server";
import { endedTerminalAccounts } from "@/lib/terminal-sessions";
import { safeInternalKey } from "@/lib/remote-desktops-internal";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** At most what one sidecar can hold open: every account's cap is far below it. */
const bodySchema = z.object({ userIds: z.array(z.string().uuid()).max(5_000) });

/**
 * Internal-only endpoint the terminal sidecar calls once a minute with every
 * account holding a terminal: the ones whose account was ended since (banned,
 * deleted) are answered, and the sidecar closes their terminals. The fallback
 * for when the web app's own call at the ban never reached the sidecar
 * (VULN-0038). The standalone remote desktop gateway asks the same for the
 * accounts holding a desktop, since it is a container the web app's call at the
 * ban never reaches. Gated by the auth secret, as `redeem` is, or by the
 * gateway's own key.
 */
export async function POST(request: Request): Promise<Response> {
    if (!(await safeInternalKey(request))) return NextResponse.json({ error: "forbidden" }, { status: 403 });
    const parsed = bodySchema.safeParse(await request.json().catch(() => null));
    // i18n-ignore read by a machine, not shown to a person
    if (!parsed.success) return NextResponse.json({ error: "invalid body" }, { status: 400 });
    return NextResponse.json({ ended: await endedTerminalAccounts(parsed.data.userIds) });
}
