/**
 * POST /api/tv/show/pad - a game on a TV opens a phone pad, as
 * `/api/arcade/pad` does for a signed-in reader. The pad belongs to whoever sent
 * the game, so their phone lists it, and it closes with the show. The game it is
 * named for is the show's, whatever the request says.
 */

import { z } from "zod";
import { describeDevice } from "@polaris/core";
import { tvPadShow } from "@/lib/tv/show/pad";
import { openPad, reusePad } from "@/lib/arcade/phone-pads";
import { tvShows } from "@/lib/tv/show/service";
import { padError } from "@/lib/arcade/pad-route";
import { rateLimit } from "@/lib/rate-limit-service";
import { smallJson } from "@/lib/tv/show/small-json";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** The pads of one show still remembered; a game holds one at a time. */
const KEPT = 8;

const bodySchema = z
    .object({ game: z.string().max(48).optional(), auto: z.boolean().optional() })
    .strict();

export async function POST(request: Request): Promise<Response> {
    const held = await tvPadShow(request);
    if (!held) return padError("unauthorized", 401);
    const body = bodySchema.safeParse(await smallJson(request));
    if (!body.success) return padError("invalidRequest", 400);
    const { show, gameId } = held;
    if (!(await rateLimit(`tv-show-pad:${show.id}`, 30, 5 * 60_000)).ok) {
        return padError("tooManyRequests", 429);
    }
    const byCode = body.data.auto !== true;
    // One show, one pad: a TV page that reloads or asks again joins the session it has
    const open = show.pads.at(-1);
    let pad = open ? reusePad(open, show.userId, byCode) : null;
    if (!pad) {
        // Listed by the TV's name, so the phone offers "on Living room" and not a browser
        pad = openPad(show.userId, {
            game: gameId,
            device: (
                show.tvName ||
                describeDevice(request.headers.get("user-agent"), null, null)
            ).slice(0, 80),
            byCode,
            stop: () => tvShows.finish(show)
        });
        if (!pad) return padError("tooManyRequests", 429);
        show.pads = [...show.pads, pad.id].slice(-KEPT);
    }
    return Response.json(pad, { headers: { "cache-control": "no-store" } });
}
