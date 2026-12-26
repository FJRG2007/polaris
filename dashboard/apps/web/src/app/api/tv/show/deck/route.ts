/**
 * GET /api/tv/show/deck - the slides of the presentation on the TV, without the
 * speaker notes: what the room sees is never handed what only the presenter reads.
 */

import { showDeck } from "@/lib/tv/show/deck";
import { viewedShow } from "@/lib/tv/show/service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request): Promise<Response> {
    const show = await viewedShow(request);
    const deck = show ? await showDeck(show, { notes: false }) : null;
    if (!deck) return new Response("Not found", { status: 404 });
    return Response.json(deck, { headers: { "cache-control": "no-store" } });
}
