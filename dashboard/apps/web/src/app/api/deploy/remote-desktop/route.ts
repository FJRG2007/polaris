import { z } from "zod";
import { prisma } from "@polaris/db";
import { NextResponse } from "next/server";
import { safeInternalKey } from "@/lib/remote-desktops-internal";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const bodySchema = z.object({
    sid: z.string().uuid(),
    event: z.enum(["connected", "alive", "ended", "unreachable", "failed"]),
    // The app reads it against its own list (model/reach.ts) and ignores anything else.
    reason: z
        .string()
        .regex(/^[a-zA-Z]{1,32}$/)
        .optional(),
    bytesIn: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER).optional(),
    bytesOut: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER).optional()
});

/**
 * Internal-only: the desktop gateway (desktop-gateway.mjs in the WebSocket
 * sidecar) says how a remote desktop session went - connected, still alive,
 * ended, or never reached its computer and why - and the Remote desktops
 * connection log records it. Gated by the same shared secret as the terminal's
 * `redeem`. A session that is already over is never reopened by a late event.
 *
 * What a session met is also the computer's latest reachability: the way it
 * traveled (the person's own path, or the computer's) is marked reachable or
 * with the reason, so the list says so without anybody pressing Check.
 */
export async function POST(request: Request): Promise<Response> {
    if (!(await safeInternalKey(request))) return NextResponse.json({ error: "forbidden" }, { status: 403 });
    const parsed = bodySchema.safeParse(await request.json().catch(() => null));
    // i18n-ignore read by a machine, not shown to a person
    if (!parsed.success) return NextResponse.json({ error: "invalid body" }, { status: 400 });
    const { sid, event, reason, bytesIn, bytesOut } = parsed.data;
    const now = new Date();
    const bytes = { bytesIn: BigInt(bytesIn ?? 0), bytesOut: BigInt(bytesOut ?? 0) };
    if (event === "connected") {
        await prisma.remoteDesktopSession.updateMany({
            where: { id: sid, outcome: "requested" },
            data: { outcome: "connected", connectedAt: now, lastSeenAt: now }
        });
        await markReach(sid, "reachable", now);
    } else if (event === "alive") {
        await prisma.remoteDesktopSession.updateMany({
            where: { id: sid, outcome: "connected", endedAt: null },
            data: { lastSeenAt: now, ...bytes }
        });
    } else if (event === "ended") {
        await prisma.remoteDesktopSession.updateMany({
            where: { id: sid, endedAt: null },
            data: { outcome: "ended", endedAt: now, lastSeenAt: now, ...bytes }
        });
    } else {
        await prisma.remoteDesktopSession.updateMany({
            where: { id: sid, outcome: "requested" },
            data: { outcome: event, endedAt: now, reason: reason ?? null }
        });
        if (event === "unreachable" && reason) await markReach(sid, reason, now);
    }
    return NextResponse.json({ ok: true });
}

/** Record what the session met on the way it traveled. */
async function markReach(sid: string, state: string, now: Date): Promise<void> {
    const session = await prisma.remoteDesktopSession.findUnique({
        where: { id: sid },
        select: { computerId: true, userId: true, pathId: true }
    });
    if (!session?.computerId) return;
    const data = { reachState: state, reachCheckedAt: now };
    const own = session.pathId
        ? await prisma.remoteComputerRoute.updateMany({
              where: { userId: session.userId, computerId: session.computerId, pathId: session.pathId },
              data
          })
        : { count: 0 };
    if (own.count > 0) return;
    await prisma.remoteComputer.updateMany({ where: { id: session.computerId, pathId: session.pathId }, data });
}
