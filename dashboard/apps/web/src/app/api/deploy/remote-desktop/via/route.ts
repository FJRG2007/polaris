import { z } from "zod";
import { prisma } from "@polaris/db";
import { NextResponse } from "next/server";
import { pathVia } from "@/lib/remote-desktops-host";
import { safeInternalKey } from "@/lib/remote-desktops-internal";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** How long after it was recorded a session may still ask for its path: a ticket's life and a margin. */
const VIA_WINDOW_MS = 3 * 60_000;

const bodySchema = z.object({ sid: z.string().uuid(), via: z.string().uuid() });

/**
 * Internal-only: the desktop gateway asks for the sign-in of the network path
 * a session travels. Answered only for a session the dashboard recorded with
 * exactly that path, that has not started yet and is minutes old, so a ticket
 * (which names the path, never its sign-in) is the only way to it and it is
 * handed out once per session start. The browser never sees this answer.
 */
export async function POST(request: Request): Promise<Response> {
    if (!(await safeInternalKey(request))) return NextResponse.json({ error: "forbidden" }, { status: 403 });
    const parsed = bodySchema.safeParse(await request.json().catch(() => null));
    // i18n-ignore read by a machine, not shown to a person
    if (!parsed.success) return NextResponse.json({ error: "invalid body" }, { status: 400 });
    const session = await prisma.remoteDesktopSession.findUnique({
        where: { id: parsed.data.sid },
        select: { pathId: true, outcome: true, requestedAt: true }
    });
    const fresh = session && Date.now() - session.requestedAt.getTime() < VIA_WINDOW_MS;
    if (!session || !fresh || session.outcome !== "requested" || session.pathId !== parsed.data.via) {
        return NextResponse.json({ error: "not found" }, { status: 404 });
    }
    const path = await prisma.remoteNetworkPath.findUnique({
        where: { id: parsed.data.via },
        select: { kind: true, config: true, encryptedSecret: true, secretNonce: true, secretKeyId: true }
    });
    const via = path ? await pathVia({ id: parsed.data.via, ...path }) : null;
    if (!via) return NextResponse.json({ error: "not found" }, { status: 404 });
    return NextResponse.json({ via });
}
