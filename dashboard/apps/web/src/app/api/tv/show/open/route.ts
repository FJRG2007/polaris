/**
 * POST /api/tv/show/open - the TV's page exchanges the ticket it was opened with
 * for an HttpOnly cookie scoped to /api/tv/show, and learns what to draw. No
 * session and no TV key: the ticket names one show on one TV and works once.
 */

import { smallJson } from "@/lib/tv/show/small-json";
import { z } from "zod";
import { callServer } from "@/lib/chat/call-server";
import { meetingTicket, openShow, screenTicket } from "@/lib/tv/show/service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const bodySchema = z.object({ ticket: z.string().min(1).max(600) });

export async function POST(request: Request): Promise<Response> {
    const body = bodySchema.safeParse(await smallJson(request));
    const protocol = request.headers.get("x-forwarded-proto") ?? new URL(request.url).protocol;
    const opened = body.success
        ? await openShow(body.data.ticket, protocol.startsWith("https"))
        : null;
    if (!opened) return new Response(null, { status: 404 });
    const { show, cookie } = opened;
    const endpoint =
        show.content.kind === "screen" || show.content.kind === "meeting"
            ? await callServer()
            : null;
    return Response.json(
        {
            kind: show.content.kind,
            media: show.content.kind === "file" ? show.content.media : null,
            title: show.title,
            game:
                show.content.kind === "game"
                    ? { id: show.content.gameId, match: show.content.match }
                    : null,
            call:
                endpoint && show.content.kind === "screen"
                    ? await screenTicket(endpoint, show, "tv")
                    : null,
            room: endpoint ? await meetingTicket(endpoint, show) : null
        },
        { headers: { "set-cookie": cookie, "cache-control": "no-store" } }
    );
}
