import { z } from "zod";
import { prisma } from "@polaris/db";
import { NextResponse } from "next/server";
import { timingSafeEqual } from "node:crypto";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const bodySchema = z.object({
    sid: z.string().uuid(),
    event: z.enum(["connected", "ended", "unreachable", "failed"]),
    bytesIn: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER).optional(),
    bytesOut: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER).optional()
});

/**
 * Internal-only: the desktop gateway (desktop-gateway.mjs in the WebSocket
 * sidecar) says how a remote desktop session went - connected, ended, or never
 * reached its computer - and the Remote desktops connection log records it.
 * Gated by the same shared secret as the terminal's `redeem`. A session that is
 * already over is never reopened by a late event.
 */
export async function POST(request: Request): Promise<Response> {
    const secret = process.env.POLARIS_AUTH_SECRET ?? "";
    const provided = request.headers.get("x-internal-key") ?? "";
    if (!secret || !safeEqual(provided, secret)) {
        return NextResponse.json({ error: "forbidden" }, { status: 403 });
    }
    const parsed = bodySchema.safeParse(await request.json().catch(() => null));
    // i18n-ignore read by a machine, not shown to a person
    if (!parsed.success) return NextResponse.json({ error: "invalid body" }, { status: 400 });
    const { sid, event, bytesIn, bytesOut } = parsed.data;
    const now = new Date();
    if (event === "connected") {
        await prisma.remoteDesktopSession.updateMany({
            where: { id: sid, outcome: "requested" },
            data: { outcome: "connected", connectedAt: now }
        });
    } else if (event === "ended") {
        await prisma.remoteDesktopSession.updateMany({
            where: { id: sid, endedAt: null },
            data: { outcome: "ended", endedAt: now, bytesIn: BigInt(bytesIn ?? 0), bytesOut: BigInt(bytesOut ?? 0) }
        });
    } else {
        await prisma.remoteDesktopSession.updateMany({
            where: { id: sid, outcome: "requested" },
            data: { outcome: event, endedAt: now }
        });
    }
    return NextResponse.json({ ok: true });
}

/** Constant-time string compare that tolerates differing lengths. */
function safeEqual(a: string, b: string): boolean {
    const ab = Buffer.from(a);
    const bb = Buffer.from(b);
    if (ab.length !== bb.length) return false;
    return timingSafeEqual(ab, bb);
}
