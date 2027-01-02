/**
 * Hearing and saying, for a caller already let in: the chat mic and voice calls
 * (`/api/polar/transcribe`, `/api/polar/speak`) and the watch routes share it,
 * so the ceilings, the rules and the usage records are one.
 *
 * Server-only.
 */

import { NextResponse } from "next/server";
import { polarLimitReached, recordPolarUsage } from "@/lib/polar/usage";
import { polarSpeaker, polarTranscriber } from "@/lib/polar/voice";
import { ruleStopOf } from "@/lib/polar/rules/errors";
import { guardTexts } from "@/lib/polar/rules/guard";
import { readCappedBody } from "@/lib/request-body";
import { companyLimitReached } from "@/lib/polar/company/limits";
import { experimental_generateSpeech as generateSpeech, experimental_transcribe as transcribe } from "ai";
import {
    acceptedAudioType,
    speakBodySchema,
    transcribeQuerySchema,
    VOICE_AUDIO_MAX_BYTES
} from "@/lib/polar/voice-call";

/** A sentence and its JSON, with room to spare. */
const BODY_MAX = 8 * 1024;

function refuse(code: string, status: number): NextResponse {
    return NextResponse.json({ error: code }, { status });
}

export async function transcribeRecording(userId: string, request: Request): Promise<Response> {
    const query = transcribeQuerySchema.safeParse(
        Object.fromEntries(new URL(request.url).searchParams)
    );
    if (!query.success) return refuse("invalid", 400);
    if (!acceptedAudioType(request.headers.get("content-type"))) {
        return refuse("unsupported_type", 415);
    }
    const bytes = await readCappedBody(request, VOICE_AUDIO_MAX_BYTES);
    if (!bytes) return refuse("too_large", 413);
    if (bytes.byteLength === 0) return refuse("invalid", 400);

    const transcriber = await polarTranscriber(userId, query.data.payer, query.data.model);
    if (!transcriber) return refuse("no_voice_provider", 409);
    const { provider, model } = transcriber.option;
    if (
        (transcriber.source === "instance" && (await polarLimitReached(userId))) ||
        (await companyLimitReached(userId, provider, model, transcriber))
    ) {
        return refuse("usage_limit", 429);
    }
    try {
        const result = await transcribe({
            model: transcriber.model,
            audio: bytes,
            abortSignal: request.signal
        });
        // The provider's own length when it reports one, the browser's otherwise.
        const seconds =
            typeof result.durationInSeconds === "number" &&
            Number.isFinite(result.durationInSeconds)
                ? result.durationInSeconds
                : query.data.durationMs / 1000;
        await recordPolarUsage({
            userId: userId,
            threadId: null,
            messageId: null,
            provider: transcriber.option.provider,
            model: transcriber.option.model,
            payer: transcriber.source,
            usage: { inputTokens: 0, outputTokens: 0, costUsd: null },
            audioSeconds: Math.ceil(seconds),
            keyId: transcriber.keyId ?? null,
            surface: "voice"
        }).catch((error) => console.error("polar: could not record a transcription", error));
        // The audio cannot be read before it is heard; the words are checked
        // before anybody gets them.
        const [text] = await guardTexts(
            { userId: userId, provider: transcriber.option.provider, model: transcriber.option.model, surface: "voice" },
            [result.text.trim()]
        );
        return NextResponse.json({ text });
    } catch (error) {
        if (ruleStopOf(error)) return refuse("rule_blocked", 403);
        console.error("polar: transcription failed", error);
        return refuse("transcribe_failed", 502);
    }
}

export async function speakSentence(userId: string, request: Request): Promise<Response> {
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

    const speaker = await polarSpeaker(userId, body.data.payer, body.data.lang);
    if (!speaker) return refuse("no_voice_provider", 409);
    try {
        const named = typeof speaker.model === "string" ? null : speaker.model;
        const [text] = await guardTexts(
            {
                userId: userId,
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
