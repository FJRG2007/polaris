/**
 * POST /api/terminal/relay - the WebSocket sidecar on this node asking about
 * the Polaris Terminal relay sockets it holds (`terminal-relay.mjs`).
 *
 * Loopback only, behind the internal key the sidecar already uses for its other
 * calls. Operations: check what a socket presented, record a terminal coming
 * online or leaving, log remote control, say where a controller's request goes, carry a request or
 * its answer to another node, and name the held terminals whose key has ended.
 */

import { z } from "zod";
import { timingSafeEqual } from "node:crypto";
import { originIp, originUserAgent } from "@polaris/core";
import { recordAudit } from "@/lib/audit-service";
import {
    TERMINAL_BODY_BYTES,
    authenticateRelaySocket,
    endedTerminals,
    paneSchema,
    reviewWatches,
    refreshTerminalPresence,
    listenForTerminalCalls,
    recordTerminalPresence,
    routeTerminalRequest,
    sendRemoteCall
} from "@/lib/terminal/relay";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const node = z.string().min(1).max(255);
const reported = z.string().max(120).nullish();

const bodySchema = z.discriminatedUnion("op", [
    z.object({
        op: z.literal("auth"),
        token: z.string().min(1).max(512),
        role: z.enum(["instance", "controller", "viewer"]),
        headers: z.record(z.string(), z.string().max(1024)).default({})
    }),
    z.object({
        op: z.literal("presence"),
        instanceId: z.string().uuid(),
        node,
        online: z.boolean(),
        name: reported,
        os: reported,
        version: reported
    }),
    z.object({
        op: z.literal("route"),
        userId: z.string().uuid(),
        keyId: z.string().uuid().nullable(),
        linkId: z.string().uuid().nullish(),
        instanceId: z.string().uuid(),
        need: z.enum(["view", "control"]).default("control")
    }),
    z.object({
        op: z.literal("control"),
        userId: z.string().uuid(),
        keyId: z.string().uuid().nullable(),
        instanceId: z.string().uuid(),
        on: z.boolean()
    }),
    z.object({ op: z.literal("watch"), node, origin: node, instanceId: z.string().uuid(), pane: paneSchema, on: z.boolean() }),
    z.object({ op: z.literal("stream"), node, instanceId: z.string().uuid(), pane: paneSchema, frame: z.unknown() }),
    z.object({
        op: z.literal("forward"),
        node,
        origin: node,
        id: z.string().uuid(),
        instanceId: z.string().uuid(),
        envelope: z.unknown()
    }),
    z.object({ op: z.literal("reply"), node, id: z.string().uuid(), frame: z.unknown() }),
    z.object({
        op: z.literal("standing"),
        node,
        instanceIds: z.array(z.string().uuid()).max(10_000),
        watches: z
            .array(
                z.object({
                    userId: z.string().uuid(),
                    keyId: z.string().uuid().nullable(),
                    linkId: z.string().uuid().nullish(),
                    instanceId: z.string().uuid(),
                    holder: node.optional()
                })
            )
            .max(100_000)
            .default([])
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
    if (raw.length > TERMINAL_BODY_BYTES)
        return Response.json({ error: "too large" }, { status: 413 });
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
        case "auth": {
            const origin = new Headers(body.headers);
            const identity = await authenticateRelaySocket({
                token: body.token,
                role: body.role,
                ip: originIp(origin),
                userAgent: originUserAgent(origin)
            });
            if (identity && "instanceId" in identity && identity.instanceId)
                listenForTerminalCalls();
            return Response.json(identity);
        }
        case "presence":
            if (body.online) listenForTerminalCalls();
            await recordTerminalPresence(body);
            return Response.json({ ok: true });
        case "route":
            listenForTerminalCalls();
            return Response.json(await routeTerminalRequest(body));
        case "control":
            await recordAudit({
                actorId: body.userId,
                action: body.on ? "terminal.control.started" : "terminal.control.ended",
                targetType: "terminalInstance",
                targetId: body.instanceId,
                metadata: { via: body.keyId ? "key" : "web" }
            });
            return Response.json({ ok: true });
        case "forward":
            return Response.json({
                ok: await sendRemoteCall(body.node, {
                    path: "/terminal/deliver",
                    body: {
                        instanceId: body.instanceId,
                        id: body.id,
                        origin: body.origin,
                        envelope: body.envelope
                    }
                })
            });
        case "reply":
            return Response.json({
                ok: await sendRemoteCall(body.node, {
                    path: "/terminal/reply",
                    body: { id: body.id, frame: body.frame }
                })
            });
        case "watch":
            return Response.json({
                ok: await sendRemoteCall(body.node, {
                    path: "/terminal/watch",
                    body: {
                        instanceId: body.instanceId,
                        pane: body.pane,
                        origin: body.origin,
                        on: body.on
                    }
                })
            });
        case "stream":
            return Response.json({
                ok: await sendRemoteCall(body.node, {
                    path: "/terminal/stream",
                    body: { instanceId: body.instanceId, pane: body.pane, frame: body.frame }
                })
            });
        case "standing": {
            const ended = await endedTerminals(body.instanceIds);
            await refreshTerminalPresence(
                body.node,
                body.instanceIds.filter((id) => !ended.includes(id))
            );
            return Response.json({ ended, ...(await reviewWatches(body.watches)) });
        }
    }
}
