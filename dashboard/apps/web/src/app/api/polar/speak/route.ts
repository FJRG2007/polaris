/**
 * POST /api/polar/speak - one sentence of Polar's answer, said out loud. The
 * body is `{ text }`; the answer is the audio itself. A voice call asks for
 * each sentence as soon as it is written, so a long answer starts playing
 * before it has finished. 409 `no_voice_provider` means no key here can say it
 * in that language, and the page speaks it with the browser's own voice.
 */

import { NextResponse } from "next/server";
import { speakSentence } from "@/lib/polar/voice-io";
import { polarCaller } from "@/lib/polar/access";
import { rateLimit } from "@/lib/rate-limit-service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function refuse(code: string, status: number): NextResponse {
    return NextResponse.json({ error: code }, { status });
}

export async function POST(request: Request): Promise<Response> {
    const user = await polarCaller("voice");
    if (user instanceof NextResponse) return user;
    if (user.viewingAs) return refuse("view_as", 403);
    // A sentence a request: a long answer is a few dozen of them.
    const limited = await rateLimit(`polar-speak:${user.id}`, 120, 60_000);
    if (!limited.ok) return refuse("rate_limited", 429);
    return speakSentence(user.id, request);
}
