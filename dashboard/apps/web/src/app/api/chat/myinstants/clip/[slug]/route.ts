/**
 * A MyInstants sound somebody played into a call from the in-call search
 * (/api/chat/myinstants/clip/<slug>?m=<meeting>&t=<pass>).
 *
 * Handed only to a seat in the call it was played in, with the pass the play
 * carried - the same door as a space's sound played there
 * (`api/chat/sounds/[soundId]`). The file is this server's copy
 * (`myInstantsClip`): nobody's browser ever asks MyInstants for it. Everybody
 * else is told there is no such sound.
 */

import { resolveSeat } from "@/lib/chat/meeting-seat";
import { myInstantsRef } from "@/lib/chat/soundboard";
import { isMyInstantsSlug } from "@/lib/chat/myinstants";
import { myInstantsClip } from "@/lib/chat/myinstants-clips";
import { readSoundTicket } from "@/lib/chat/soundboard-ticket";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function missing(): Response {
    return new Response("Not found", {
        status: 404,
        headers: { "Cache-Control": "private, no-store" }
    });
}

export async function GET(
    request: Request,
    { params }: { params: Promise<{ slug: string }> }
): Promise<Response> {
    const { slug: raw } = await params;
    const slug = raw.toLowerCase();
    if (!isMyInstantsSlug(slug)) return missing();

    const query = new URL(request.url).searchParams;
    const meetingId = query.get("m")?.toLowerCase() ?? "";
    const ticket = query.get("t") ?? "";
    if (!UUID.test(meetingId) || !ticket) return missing();
    if (!readSoundTicket(ticket, myInstantsRef(slug), meetingId)) return missing();
    if (!(await resolveSeat(meetingId))) return missing();

    try {
        const sound = await myInstantsClip(slug);
        return new Response(sound.bytes as BodyInit, {
            headers: {
                "Content-Type": sound.mime,
                "Content-Length": String(sound.bytes.length),
                "Cache-Control": "private, max-age=600",
                "X-Content-Type-Options": "nosniff",
                "Content-Security-Policy": "default-src 'none'; sandbox",
                "Content-Disposition": "inline"
            }
        });
    } catch {
        return missing();
    }
}
