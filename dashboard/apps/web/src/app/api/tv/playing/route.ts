/**
 * /api/tv/playing - what the TV is playing. POST says it, on every change; GET is
 * held open for up to 25 seconds while something plays, for what somebody asked
 * of it (play, pause, seek, stop).
 */

import { z } from "zod";
import { tvCaller } from "@/lib/tv/auth";
import { tvPlaying } from "@/lib/tv/playing/service";
import { withKeyUsage } from "@/lib/api-usage/recorder";
import { reportSchema, ARTWORK_MAX_CHARS } from "@/lib/tv/playing/schema";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const WAIT_MAX_S = 25;
/** A report with its picture, and room for the longest titles. */
const BODY_MAX_CHARS = ARTWORK_MAX_CHARS + 8_000;

const querySchema = z.object({
    wait: z.coerce.number().int().min(0).max(WAIT_MAX_S).default(WAIT_MAX_S)
});

const answer = (body: unknown): Response =>
    Response.json(body, { headers: { "cache-control": "no-store" } });

export const GET = withKeyUsage(async (request: Request): Promise<Response> => {
    const caller = await tvCaller(request, "-playing-wait");
    if (caller instanceof Response) return caller;
    const query = querySchema.safeParse(Object.fromEntries(new URL(request.url).searchParams));
    if (!query.success) return new Response(null, { status: 400 });
    const wait = query.data.wait * 1000;
    const commands = await tvPlaying.collect(caller.keyId, wait, request.signal);
    // Not known after a restart here: the TV then says again what plays.
    return answer({ commands, known: tvPlaying.read(caller.keyId) !== null });
});

export const POST = withKeyUsage(async (request: Request): Promise<Response> => {
    const caller = await tvCaller(request, "-playing");
    if (caller instanceof Response) return caller;
    // Bytes of a title outside ASCII run to four a character.
    if (Number(request.headers.get("content-length") ?? 0) > BODY_MAX_CHARS * 2) {
        return new Response(null, { status: 413 });
    }
    const raw = await request.text();
    if (raw.length > BODY_MAX_CHARS) return new Response(null, { status: 413 });
    let json: unknown;
    try {
        json = JSON.parse(raw);
    } catch {
        return new Response(null, { status: 400 });
    }
    const body = reportSchema.safeParse(json);
    if (!body.success) return new Response(null, { status: 400 });
    return answer(tvPlaying.report(caller.keyId, body.data.session));
});
