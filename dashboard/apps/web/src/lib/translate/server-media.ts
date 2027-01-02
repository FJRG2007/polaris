/**
 * What the Translate app reads that is not text, on this server: the words in
 * a picture (the document reader, which ends at Polar's vision model) and the
 * words in a recording (the transcription model Polar dictates with). Both go through the
 * keys and limits Polar already has, so whatever answers Polar answers here
 * and nothing new has to be set up.
 *
 * The bytes are held in memory only for the call to the provider and never
 * stored.
 *
 * Server-only.
 */

import { guardTexts } from "@/lib/polar/rules/guard";
import { readDocument } from "@/lib/documents/reader";
import { polarReadsImages } from "@/lib/documents/polar-engine";
import { EngineRefusal } from "@/lib/translate/server-engines";
import { experimental_transcribe as transcribe } from "ai";
import { polarTranscriber, polarVoiceAvailability } from "@/lib/polar/voice";
import { polarLimitReached, recordPolarUsage } from "@/lib/polar/usage";

export interface MediaStatus {
    /** A model that reads pictures can answer this person. */
    images: boolean;
    /** A transcription model can answer this person. */
    audio: boolean;
}

/** What this person can have read here. Sends nothing. */
export async function serverMediaStatus(userId: string): Promise<MediaStatus> {
    const [images, audio] = await Promise.all([
        polarReadsImages(userId),
        polarVoiceAvailability(userId).then(
            (voice) => voice.dictation,
            () => false
        )
    ]);
    return { images, audio };
}

/** One line of text in a picture; `box` is `[x, y, width, height]`, 0 to 1. */
export interface ImageLine {
    text: string;
    box: [number, number, number, number] | null;
}

/**
 * The lines of text in an image, read by the document reader
 * (`lib/documents/reader.ts`) on Polar's vision model. Kept for a Translate
 * bundle built before host API 1.7, which calls this rather than
 * `documents.readDocument`. Throws `EngineRefusal` for what the reader is told.
 */
export async function serverReadImage(
    userId: string,
    image: Uint8Array,
    _mediaType: string
): Promise<{ lines: ImageLine[] }> {
    try {
        const read = await readDocument(userId, { bytes: image, surface: "translate" });
        return {
            lines: read.lines.map((line) => ({
                text: line.text,
                box: line.box ? [line.box[0], line.box[1], line.box[2], line.box[3]] : null
            }))
        };
    } catch (caught) {
        const code =
            caught instanceof Error && caught.name === "DocumentReadRefusal"
                ? (caught as Error & { code?: string }).code
                : null;
        if (code === "not-configured") throw new EngineRefusal("unavailable");
        if (code === "limit") throw new EngineRefusal("limit");
        if (code === null) console.error("translate: reading an image failed", caught);
        throw new EngineRefusal("failed");
    }
}

/** What was said in a recording. Throws `EngineRefusal` for what the reader is told. */
export async function serverTranscribe(
    userId: string,
    audio: Uint8Array,
    durationMs: number
): Promise<{ text: string }> {
    const transcriber = await polarTranscriber(userId);
    if (!transcriber) throw new EngineRefusal("unavailable");
    if (transcriber.source === "instance" && (await polarLimitReached(userId))) {
        throw new EngineRefusal("limit");
    }
    try {
        const result = await transcribe({
            model: transcriber.model,
            audio,
            abortSignal: AbortSignal.timeout(120_000)
        });
        const seconds =
            typeof result.durationInSeconds === "number" &&
            Number.isFinite(result.durationInSeconds)
                ? result.durationInSeconds
                : durationMs / 1000;
        await recordPolarUsage({
            userId,
            threadId: null,
            messageId: null,
            provider: transcriber.option.provider,
            model: transcriber.option.model,
            payer: transcriber.source,
            usage: { inputTokens: 0, outputTokens: 0, costUsd: null },
            audioSeconds: Math.ceil(seconds),
            keyId: transcriber.keyId ?? null,
            surface: "translate"
        }).catch((error: unknown) => console.error("translate: could not record usage", error));
        const [text] = await guardTexts(
            {
                userId,
                provider: transcriber.option.provider,
                model: transcriber.option.model,
                surface: "translate"
            },
            [result.text.trim()]
        );
        return { text: text! };
    } catch (error) {
        console.error("translate: transcription failed", error);
        throw new EngineRefusal("failed");
    }
}
