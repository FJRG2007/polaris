/**
 * GET /api/polar/transcribe - whether this person can be heard at all:
 * `{ available }`, which the chat composer asks before offering private
 * dictation. A person Polar is closed to is answered `false`, not refused, so
 * the composer has one shape to read.
 *
 * POST /api/polar/transcribe?durationMs=<n> - what somebody said to Polar, as
 * text: dictation into the composer, and each turn of a voice call. The body is
 * the recording; its Content-Type says what it is. Answers `{ text }`.
 *
 * The model is the one picked in the mic menu (`model`, else the stored pick),
 * or the fastest one a key is held for. On the key this Polaris shares, the
 * administrator's ceilings apply as they do to a chat answer, and every
 * transcription is recorded in `PolarUsage` with its length in seconds.
 *
 * The recording is held in memory only for the call to the provider and never
 * stored.
 */

import { NextResponse } from "next/server";
import { transcribeRecording } from "@/lib/polar/voice-io";
import { polarCaller } from "@/lib/polar/access";
import { polarVoiceAvailability } from "@/lib/polar/voice";
import { rateLimit } from "@/lib/rate-limit-service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function refuse(code: string, status: number): NextResponse {
    return NextResponse.json({ error: code }, { status });
}

export async function GET(): Promise<Response> {
    const user = await polarCaller();
    if (user instanceof NextResponse) {
        return user.status === 403 ? NextResponse.json({ available: false }) : user;
    }
    if (user.viewingAs) return NextResponse.json({ available: false });
    const limited = await rateLimit(`polar-transcribe-check:${user.id}`, 60, 60_000);
    if (!limited.ok) return refuse("rate_limited", 429);
    const voice = await polarVoiceAvailability(user.id);
    return NextResponse.json(
        { available: voice.dictation },
        { headers: { "Cache-Control": "private, max-age=60" } }
    );
}

export async function POST(request: Request): Promise<Response> {
    const user = await polarCaller("voice");
    if (user instanceof NextResponse) return user;
    if (user.viewingAs) return refuse("view_as", 403);
    const limited = await rateLimit(`polar-transcribe:${user.id}`, 30, 60_000);
    if (!limited.ok) return refuse("rate_limited", 429);
    return transcribeRecording(user.id, request);
}
