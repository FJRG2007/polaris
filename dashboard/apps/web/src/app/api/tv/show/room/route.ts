/**
 * POST /api/tv/show/room - a new ticket for the call on the TV, asked when its
 * page has lost the call server and rejoins. The ticket is short-lived, so this
 * is the only way back in, and `viewedShow` gives it only while the sender is
 * still in the call.
 */

import { callServer } from "@/lib/chat/call-server";
import { rateLimit } from "@/lib/rate-limit-service";
import { meetingTicket, viewedShow } from "@/lib/tv/show/service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: Request): Promise<Response> {
    const show = await viewedShow(request);
    if (!show) return new Response(null, { status: 404 });
    // Well above what a restarting call server asks for.
    if (!(await rateLimit(`tv-show-room:${show.id}`, 30, 5 * 60_000)).ok) {
        return new Response(null, { status: 429 });
    }
    const endpoint = await callServer();
    const room = endpoint ? await meetingTicket(endpoint, show) : null;
    if (!room) return new Response(null, { status: 503 });
    return Response.json({ room }, { headers: { "cache-control": "no-store" } });
}
