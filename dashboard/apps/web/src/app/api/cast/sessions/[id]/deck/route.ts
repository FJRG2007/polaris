/**
 * GET /api/cast/sessions/[id]/deck - the presenter view's slides and speaker
 * notes, for the person who put the presentation up and nobody else.
 */

import { apiUser } from "@/lib/api-session";
import { showDeck } from "@/lib/tv/show/deck";
import { tvShows } from "@/lib/tv/show/service";
import { showRefusalResponse } from "@/lib/tv/show/refusal-response";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(_request: Request, context: { params: Promise<{ id: string }> }): Promise<Response> {
    const user = await apiUser();
    if (user instanceof Response) return user;
    const { id } = await context.params;
    const show = tvShows.get(id);
    if (!show || show.userId !== user.id || show.endedAt !== null) return showRefusalResponse("gone");
    const deck = await showDeck(show, { notes: true });
    if (!deck) return showRefusalResponse("cannotRead");
    return Response.json(deck, { headers: { "cache-control": "no-store" } });
}
