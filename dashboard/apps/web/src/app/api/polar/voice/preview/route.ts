/**
 * POST /api/polar/voice/preview - one sentence in a voice, so it can be heard
 * before a call. Spoken with the provider's speech API on the person's own key.
 */

import { z } from "zod";
import { generateSpeech } from "ai";
import { NextResponse } from "next/server";
import { createOpenAI } from "@ai-sdk/openai";
import { createGoogle } from "@ai-sdk/google";
import { rateLimit } from "@/lib/rate-limit-service";
import { voiceModel } from "@/lib/polar/voice-models";
import { ruleStopOf } from "@/lib/polar/rules/errors";
import { assertDirectChannel } from "@/lib/polar/rules/guard";
import { polarAccessFor, polarCaller, polarCredentialFor } from "@/lib/polar/access";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const bodySchema = z
    .object({
        model: z.string().max(64),
        voice: z.string().max(64),
        lang: z.string().max(35).default("en-US")
    })
    .strict();

const SENTENCES: Record<string, string> = {
    es: "Hola, soy Polar. Así es como sueno.",
    en: "Hi, I'm Polar. This is how I sound."
};

const refuse = (code: string, status: number) => NextResponse.json({ error: code }, { status });

export async function POST(request: Request): Promise<Response> {
    const user = await polarCaller("voice");
    if (user instanceof NextResponse) return user;
    if (user.viewingAs) return refuse("view_as", 403);
    if (!(await rateLimit(`polar-voice-preview:${user.id}`, 20, 60_000)).ok)
        return refuse("rate_limited", 429);
    const body = bodySchema.safeParse(await request.json().catch(() => null));
    if (!body.success) return refuse("invalid", 400);
    const model = voiceModel(body.data.model);
    if (!model || !model.voices.includes(body.data.voice) || !model.previews(body.data.voice))
        return refuse("no_preview", 409);
    const access = await polarAccessFor(user.id);
    const credential = await polarCredentialFor(user.id, model.provider, "own", access);
    if (!credential || credential.source !== "own" || credential.baseUrl)
        return refuse("no_key", 409);
    try {
        await assertDirectChannel(user.id, model.provider);
    } catch (error) {
        if (ruleStopOf(error)) return refuse("rule_blocked", 403);
        throw error;
    }
    try {
        const { audio } = await generateSpeech({
            model:
                model.provider === "google-ai"
                    ? createGoogle({ apiKey: credential.secret }).speech("gemini-3.8-flash-tts")
                    : createOpenAI({ apiKey: credential.secret }).speech("gpt-4o-mini-tts"),
            text: SENTENCES[body.data.lang.slice(0, 2)] ?? SENTENCES.en!,
            voice: body.data.voice,
            maxRetries: 0,
            abortSignal: AbortSignal.timeout(20_000)
        });
        return new Response(Buffer.from(audio.uint8Array), {
            headers: { "Content-Type": audio.mediaType, "Cache-Control": "private, max-age=86400" }
        });
    } catch (error) {
        console.warn("polar: no voice preview", error instanceof Error ? error.name : "error");
        return refuse("failed", 502);
    }
}
