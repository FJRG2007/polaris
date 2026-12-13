/**
 * POST /api/deploy/remote-support - the WebSocket sidecar on this node asking
 * about the remote-support sockets it holds (`support-relay.mjs`).
 *
 * Loopback only, behind the internal key the sidecar already uses for its other
 * calls. Operations: let a socket in on its ticket, record what happened on a
 * session, and name the held sessions that have ended meanwhile.
 */

import { z } from "zod";
import { timingSafeEqual } from "node:crypto";
import { SUPPORT_END_REASONS, SUPPORT_MODES, SUPPORT_ROLES } from "@polaris/core/support-protocol";
import {
    admitSupportSocket,
    endedSupportSessions,
    recordSupportEvent
} from "@/lib/remote-support/relay-service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Far above the largest body any operation sends: a standing check of a full sidecar. */
const BODY_BYTES = 512 * 1024;

const sessionId = z.string().uuid();
const byteCount = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);

const bodySchema = z.discriminatedUnion("op", [
    z.object({
        op: z.literal("admit"),
        token: z.string().min(1).max(1024),
        role: z.enum(SUPPORT_ROLES)
    }),
    z.object({
        op: z.literal("paired"),
        sessionId,
        hostName: z.string().trim().max(120).nullish()
    }),
    z.object({
        op: z.literal("consent"),
        sessionId,
        decision: z.enum(["allow", "deny"]),
        mode: z.enum(SUPPORT_MODES)
    }),
    z.object({ op: z.literal("alive"), sessionId, bytesIn: byteCount, bytesOut: byteCount }),
    z.object({
        op: z.literal("ended"),
        sessionId,
        reason: z.enum(SUPPORT_END_REASONS),
        bytesIn: byteCount,
        bytesOut: byteCount
    }),
    z.object({
        op: z.literal("standing"),
        sessions: z
            .array(z.object({ sessionId, userIds: z.array(z.string().uuid()).max(2) }))
            .max(10_000)
    })
]);

function safeEqual(a: string, b: string): boolean {
    const ab = Buffer.from(a);
    const bb = Buffer.from(b);
    return ab.length === bb.length && timingSafeEqual(ab, bb);
}

export async function POST(request: Request): Promise<Response> {
    const secret = process.env.POLARIS_AUTH_SECRET ?? "";
    if (!secret || !safeEqual(request.headers.get("x-internal-key") ?? "", secret))
        return Response.json({ error: "forbidden" }, { status: 403 });
    const raw = await request.text();
    // i18n-ignore read by a machine, not shown to a person
    if (raw.length > BODY_BYTES) return Response.json({ error: "too large" }, { status: 413 });
    let json: unknown;
    try {
        json = JSON.parse(raw);
    } catch {
        json = null;
    }
    const parsed = bodySchema.safeParse(json);
    // i18n-ignore read by a machine, not shown to a person
    if (!parsed.success) return Response.json({ error: "invalid body" }, { status: 400 });
    const body = parsed.data;

    switch (body.op) {
        case "admit":
            return Response.json(await admitSupportSocket({ token: body.token, role: body.role }));
        case "paired":
            await recordSupportEvent({
                event: "paired",
                sessionId: body.sessionId,
                hostName: body.hostName ?? null
            });
            return Response.json({ ok: true });
        case "consent":
            await recordSupportEvent({
                event: "consent",
                sessionId: body.sessionId,
                decision: body.decision,
                mode: body.mode
            });
            return Response.json({ ok: true });
        case "alive":
            await recordSupportEvent({
                event: "alive",
                sessionId: body.sessionId,
                bytesIn: body.bytesIn,
                bytesOut: body.bytesOut
            });
            return Response.json({ ok: true });
        case "ended":
            await recordSupportEvent({
                event: "ended",
                sessionId: body.sessionId,
                reason: body.reason,
                bytesIn: body.bytesIn,
                bytesOut: body.bytesOut
            });
            return Response.json({ ok: true });
        case "standing":
            return Response.json({ ended: await endedSupportSessions(body.sessions) });
    }
}
