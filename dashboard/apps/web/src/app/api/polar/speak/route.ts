/**
 * POST /api/polar/speak - one sentence of Polar's answer, said out loud. The
 * body is `{ text }`; the answer is the audio itself. A voice call asks for
 * each sentence as soon as it is written, so a long answer starts playing
 * before it has finished. 409 `no_voice_provider` means no key here can say it
 * in that language, and the page speaks it with the browser's own voice.
 */

import { ruleStopOf } from "@/lib/polar/rules/errors";
import { guardTexts } from "@/lib/polar/rules/guard";
import { NextResponse } from "next/server";
import { experimental_generateSpeech as generateSpeech } from "ai";
import { polarCaller } from "@/lib/polar/access";
import { polarSpeaker } from "@/lib/polar/voice";
import { readCappedBody } from "@/lib/request-body";
import { rateLimit } from "@/lib/rate-limit-service";
import { speakBodySchema } from "@/lib/polar/voice-call";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** A sentence and its JSON, with room to spare. */
const BODY_MAX = 8 * 1024;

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

    const bytes = await readCappedBody(request, BODY_MAX);
    if (!bytes) return refuse("too_large", 413);
    let raw: unknown;
    try {
        raw = JSON.parse(new TextDecoder().decode(bytes));
    } catch {
        return refuse("invalid", 400);
    }
    const body = speakBodySchema.safeParse(raw);
    if (!body.success) return refuse("invalid", 400);

    const speaker = await polarSpeaker(user.id, body.data.payer, body.data.lang);
    if (!speaker) return refuse("no_voice_provider", 409);
    try {
        const named = typeof speaker.model === "string" ? null : speaker.model;
        const [text] = await guardTexts(
            {
                userId: user.id,
                provider: named?.provider?.split(".")[0] ?? "",
                model: named?.modelId ?? "",
                surface: "voice",
                phase: "answer"
            },
            [body.data.text]
        );
        const result = await generateSpeech({
            model: speaker.model,
            text: text!,
            voice: speaker.voice,
            outputFormat: speaker.format,
            abortSignal: request.signal
        });
        const audio = result.audio.uint8Array;
        return new Response(new Uint8Array(audio), {
            headers: {
                "Content-Type": result.audio.mediaType || speaker.mediaType,
                "Cache-Control": "no-store"
            }
        });
    } catch (error) {
        if (ruleStopOf(error)) return refuse("rule_blocked", 403);
        console.error("polar: speech failed", error);
        return refuse("speak_failed", 502);
    }
}
