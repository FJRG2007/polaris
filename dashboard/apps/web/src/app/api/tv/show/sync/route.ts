/**
 * POST /api/tv/show/sync - the TV's page says what it is doing and collects what
 * the sender asked of it, about once a second. `ended` closes the page.
 */

import { smallJson } from "@/lib/tv/show/small-json";
import { z } from "zod";
import { ROOM_LAYOUTS } from "@/lib/tv/show/room";
import { tvShows, viewedShow } from "@/lib/tv/show/service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** A check-in sooner than this after the last one is refused. */
const MIN_GAP_MS = 250;

const seconds = z.number().finite().min(0).max(1_000_000).nullish();
const pageNumber = z.number().int().min(1).max(100_000).nullish();
const bodySchema = z.object({
    ack: z.number().int().min(0),
    report: z
        .object({
            phase: z.enum(["loading", "playing", "paused", "buffering", "ended", "failed"]),
            position: seconds,
            duration: seconds,
            volume: z.number().min(0).max(100).nullish(),
            muted: z.boolean().nullish(),
            page: pageNumber,
            pages: pageNumber,
            layout: z.enum(ROOM_LAYOUTS).optional(),
            step: z.number().int().min(0).max(100_000).nullish()
        })
        .nullable()
});

export async function POST(request: Request): Promise<Response> {
    const headers = { "cache-control": "no-store" };
    const show = await viewedShow(request);
    if (!show) return Response.json({ ended: true, commands: [] }, { headers });
    // The page's first check-in follows its claim at once.
    if (show.tvSeenAt !== show.claimedAt && Date.now() - show.tvSeenAt < MIN_GAP_MS) {
        return new Response(null, { status: 429 });
    }
    const body = bodySchema.safeParse(await smallJson(request));
    if (!body.success) return new Response(null, { status: 400 });
    return Response.json(tvShows.sync(show.id, show.keyId, body.data), { headers });
}
