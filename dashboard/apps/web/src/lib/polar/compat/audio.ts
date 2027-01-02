/**
 * `POST /v1/audio/speech` and `POST /v1/audio/transcriptions`: OpenAI's audio
 * API (platform.openai.com/docs/api-reference/audio) on the keys Polar's own
 * voice spends (`voice.ts`).
 *
 * A transcription is multipart, so it is the one body here read before it is
 * JSON: the caller is authenticated first, then at most `AUDIO_UPLOAD_MAX`
 * bytes are read (OpenAI's own 25 MB ceiling) and only then parsed. The
 * recording is held in memory for the call to the provider and never stored.
 */

import { companyLimitReached } from "@/lib/polar/company/limits";
import { guardTexts } from "@/lib/polar/rules/guard";
import {
    experimental_generateSpeech as generateSpeech,
    experimental_transcribe as transcribe
} from "ai";
import { compatCaller } from "@/lib/polar/compat/auth";
import {
    compatError,
    errorResponse,
    isCompatError,
    providerError
} from "@/lib/polar/compat/errors";
import { readJsonBody } from "@/lib/polar/compat/run";
import { SPEECH_MEDIA_TYPES, speechRequestSchema } from "@/lib/polar/compat/gateway-schemas";
import { textTokens } from "@/lib/polar/compat/tokens";
import { requestTags } from "@/lib/polar/gateway/tags";
import { answeredHeaders } from "@/lib/polar/gateway/answer-headers";
import { noteAppError } from "@/lib/polar/gateway/app-errors";
import { gatewayAdmission, usageClient } from "@/lib/polar/gateway/call";
import { resolveSpeechModel, transcriptionPick } from "@/lib/polar/gateway/media";
import { appRoom } from "@/lib/polar/gateway/app-plan";
import { TRANSCRIPTION_PROVIDERS } from "@/lib/polar/transcription";
import { polarTranscriber, VOICE_PROVIDERS } from "@/lib/polar/voice";
import { polarLimitReached, recordPolarUsage } from "@/lib/polar/usage";
import { readCappedBody } from "@/lib/request-body";
import { appPermits } from "@/lib/polar/gateway/app-resolve";

/** Most bytes a transcription upload may hold, form fields included. */
export const AUDIO_UPLOAD_MAX = 25 * 1024 * 1024 + 64 * 1024;

const sharedLimit = () =>
    compatError(
        "rate_limit_error",
        "This account has reached the usage limit an administrator set for the shared model key."
    );

export async function createSpeech(request: Request): Promise<Response> {
    const caller = await compatCaller(request);
    if (isCompatError(caller)) return errorResponse(caller, "openai");
    const body = await readJsonBody(request, speechRequestSchema, caller);
    if (isCompatError(body)) return errorResponse(body, "openai");
    const admitted = await gatewayAdmission(caller, { perUser: true, feature: "voice" });
    if (admitted) return errorResponse(admitted, "openai");
    const voice = typeof body.voice === "string" ? body.voice : body.voice?.id;
    const rules = await appRoom(caller.profile, (slug) =>
        VOICE_PROVIDERS.some((provider) => provider.slug === slug)
    );
    if (isCompatError(rules)) return errorResponse(rules, "openai");
    const speaker = await resolveSpeechModel(
        caller.userId,
        caller.access,
        body.model,
        voice,
        rules
    );
    if (!speaker) {
        return errorResponse(
            compatError(
                "permission_error",
                "No speech model key is set up in Polaris. Add one in Polar's settings, or ask an administrator to share one."
            ),
            "openai"
        );
    }
    if (
        (speaker.credential.source === "instance" && (await polarLimitReached(caller.userId))) ||
        (await companyLimitReached(caller.userId, speaker.provider, speaker.modelId, speaker.credential))
    ) {
        return errorResponse(sharedLimit(), "openai");
    }
    try {
        const [input] = await guardTexts(
            {
                userId: caller.userId,
                provider: speaker.provider,
                model: speaker.modelId,
                surface: "api"
            },
            [body.input]
        );
        const result = await generateSpeech({
            model: speaker.model,
            text: input!,
            voice: speaker.voice,
            outputFormat: body.response_format,
            speed: body.speed,
            instructions: body.instructions,
            maxRetries: 0,
            abortSignal: request.signal
        });
        void recordPolarUsage({
            userId: caller.userId,
            threadId: null,
            messageId: null,
            provider: speaker.provider,
            model: speaker.modelId,
            payer: speaker.credential.source,
            usage: { inputTokens: textTokens(body.input), outputTokens: 0, costUsd: null },
            keyId: speaker.credential.keyId ?? null,
            surface: "api",
            gateway: usageClient(caller)
        }).catch((error: unknown) => {
            console.error(
                "polar api: usage not recorded",
                error instanceof Error ? error.message : error
            );
        });
        const mediaType =
            result.audio.mediaType ||
            (body.response_format ? SPEECH_MEDIA_TYPES[body.response_format] : speaker.mediaType);
        return new Response(new Uint8Array(result.audio.uint8Array), {
            headers: {
                "content-type": mediaType,
                "cache-control": "no-store",
                ...answeredHeaders({ provider: speaker.provider, model: speaker.modelId }, 0)
            }
        });
    } catch (error) {
        const failed = providerError(error);
        noteAppError(caller, failed);
        return errorResponse(failed, "openai");
    }
}

const TRANSCRIPTION_FORMATS = ["json", "text", "verbose_json", "srt", "vtt"] as const;
type TranscriptionFormat = (typeof TRANSCRIPTION_FORMATS)[number];

interface Segment {
    text: string;
    startSecond: number;
    endSecond: number;
}

/** A time as SubRip (`00:00:01,250`) or WebVTT (`00:00:01.250`) writes it. Pure. */
export function cueTime(seconds: number, separator: "," | "."): string {
    const ms = Math.max(0, Math.round(seconds * 1000));
    const pad = (value: number, width = 2) => String(value).padStart(width, "0");
    return `${pad(Math.floor(ms / 3_600_000))}:${pad(Math.floor(ms / 60_000) % 60)}:${pad(Math.floor(ms / 1000) % 60)}${separator}${pad(ms % 1000, 3)}`;
}

/** The transcription in the format asked. Pure. */
export function transcriptionBody(
    format: TranscriptionFormat,
    result: {
        text: string;
        segments: readonly Segment[];
        language?: string;
        durationInSeconds?: number;
    }
): { body: string; type: string } {
    const text = result.text.trim();
    const segments =
        result.segments.length > 0
            ? result.segments
            : [{ text, startSecond: 0, endSecond: result.durationInSeconds ?? 0 }];
    switch (format) {
        case "text":
            return { body: text, type: "text/plain; charset=utf-8" };
        case "srt":
            return {
                body: segments
                    .map(
                        (segment, index) =>
                            `${index + 1}\n${cueTime(segment.startSecond, ",")} --> ${cueTime(segment.endSecond, ",")}\n${segment.text.trim()}\n`
                    )
                    .join("\n"),
                type: "application/x-subrip; charset=utf-8"
            };
        case "vtt":
            return {
                body: `WEBVTT\n\n${segments
                    .map(
                        (segment) =>
                            `${cueTime(segment.startSecond, ".")} --> ${cueTime(segment.endSecond, ".")}\n${segment.text.trim()}\n`
                    )
                    .join("\n")}`,
                type: "text/vtt; charset=utf-8"
            };
        case "verbose_json":
            return {
                body: JSON.stringify({
                    task: "transcribe",
                    language: result.language ?? null,
                    duration: result.durationInSeconds ?? null,
                    text,
                    segments: result.segments.map((segment, id) => ({
                        id,
                        start: segment.startSecond,
                        end: segment.endSecond,
                        text: segment.text
                    }))
                }),
                type: "application/json"
            };
        default:
            return { body: JSON.stringify({ text }), type: "application/json" };
    }
}

export async function createTranscription(request: Request): Promise<Response> {
    // Who is asking, before a byte of the upload is read.
    const caller = await compatCaller(request);
    if (isCompatError(caller)) return errorResponse(caller, "openai");
    caller.tags = requestTags(request.headers);
    const admitted = await gatewayAdmission(caller, { perUser: true, feature: "voice" });
    if (admitted) return errorResponse(admitted, "openai");
    const type = request.headers.get("content-type") ?? "";
    if (!/^multipart\/form-data/i.test(type)) {
        return errorResponse(
            compatError("invalid_request_error", "Send the audio as multipart/form-data."),
            "openai"
        );
    }
    const bytes = await readCappedBody(request, AUDIO_UPLOAD_MAX);
    if (!bytes)
        return errorResponse(
            compatError("request_too_large", "The audio file is larger than 25 MB."),
            "openai"
        );
    let form: FormData;
    try {
        form = await new Response(bytes, { headers: { "content-type": type } }).formData();
    } catch {
        return errorResponse(
            compatError("invalid_request_error", "The form could not be read."),
            "openai"
        );
    }
    const file = form.get("file");
    if (!file || typeof file === "string" || file.size === 0) {
        return errorResponse(
            compatError("invalid_request_error", "file: an audio file is required."),
            "openai"
        );
    }
    const formatField = String(form.get("response_format") ?? "json");
    const format = (TRANSCRIPTION_FORMATS as readonly string[]).includes(formatField)
        ? (formatField as TranscriptionFormat)
        : null;
    if (!format)
        return errorResponse(
            compatError("invalid_request_error", "response_format: unsupported."),
            "openai"
        );

    const model = form.get("model");
    const transcriber = await polarTranscriber(
        caller.userId,
        null,
        transcriptionPick(typeof model === "string" ? model : null)
    );
    if (!transcriber) {
        return errorResponse(
            compatError(
                "permission_error",
                "No transcription model key is set up in Polaris. Add one in Polar's settings, or ask an administrator to share one."
            ),
            "openai"
        );
    }
    const room = await appRoom(caller.profile, (slug) =>
        TRANSCRIPTION_PROVIDERS.some((provider) => provider.slug === slug)
    );
    if (isCompatError(room)) return errorResponse(room, "openai");
    if (
        !appPermits(
            room,
            transcriber.option.provider,
            transcriber.option.model,
            transcriber.keyId ?? null
        )
    ) {
        return errorResponse(
            compatError("permission_error", "This app may not use the transcription model."),
            "openai"
        );
    }
    if (
        (transcriber.source === "instance" && (await polarLimitReached(caller.userId))) ||
        (await companyLimitReached(
            caller.userId,
            transcriber.option.provider,
            transcriber.option.model,
            transcriber
        ))
    ) {
        return errorResponse(sharedLimit(), "openai");
    }
    try {
        const result = await transcribe({
            model: transcriber.model,
            audio: new Uint8Array(await file.arrayBuffer()),
            maxRetries: 0,
            abortSignal: request.signal
        });
        const seconds =
            typeof result.durationInSeconds === "number" &&
            Number.isFinite(result.durationInSeconds)
                ? result.durationInSeconds
                : 0;
        void recordPolarUsage({
            userId: caller.userId,
            threadId: null,
            messageId: null,
            provider: transcriber.option.provider,
            model: transcriber.option.model,
            payer: transcriber.source,
            usage: { inputTokens: 0, outputTokens: 0, costUsd: null },
            audioSeconds: Math.ceil(seconds),
            keyId: transcriber.keyId ?? null,
            surface: "api",
            gateway: usageClient(caller)
        }).catch((error: unknown) => {
            console.error(
                "polar api: usage not recorded",
                error instanceof Error ? error.message : error
            );
        });
        const spoken = {
            userId: caller.userId,
            provider: transcriber.option.provider,
            model: transcriber.option.model,
            surface: "api"
        };
        const [heard, ...lines] = await guardTexts(spoken, [
            result.text,
            ...result.segments.map((segment) => segment.text)
        ]);
        const answer = transcriptionBody(format, {
            text: heard!,
            segments: result.segments.map((segment, index) => ({
                ...segment,
                text: lines[index]!
            })),
            language: result.language,
            durationInSeconds: result.durationInSeconds
        });
        const who = { provider: transcriber.option.provider, model: transcriber.option.model };
        return new Response(answer.body, {
            headers: { "content-type": answer.type, ...answeredHeaders(who, 0) }
        });
    } catch (error) {
        const failed = providerError(error);
        noteAppError(caller, failed);
        return errorResponse(failed, "openai");
    }
}
