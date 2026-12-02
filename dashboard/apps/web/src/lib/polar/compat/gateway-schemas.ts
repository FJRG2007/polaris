/**
 * The request bodies of the gateway's OpenAI-style routes, as each route
 * parses them. Their own module, with nothing but zod in it, so the API
 * reference (`lib/api-docs/routes.ts`) documents exactly these without
 * importing the routes' server code.
 *
 * Pure.
 */

import { z } from "zod";

/** Most inputs one request may carry (OpenAI's own ceiling). */
export const EMBEDDING_INPUTS_MOST = 2048;
/** Most characters one input, and all of them together, may hold. */
export const EMBEDDING_INPUT_CHARS = 32_000;
export const EMBEDDING_TOTAL_CHARS = 2_000_000;

export const embeddingRequestSchema = z
    .object({
        model: z.string().trim().min(1).max(300),
        input: z.union([z.string(), z.array(z.string()).min(1).max(EMBEDDING_INPUTS_MOST), z.array(z.number()), z.array(z.array(z.number()))]),
        dimensions: z.number().int().min(1).max(8192).optional(),
        encoding_format: z.enum(["float", "base64"]).optional(),
        user: z.string().max(256).optional()
    })
    .passthrough();
export type EmbeddingRequest = z.infer<typeof embeddingRequestSchema>;

/** Most pictures one request may ask for. */
export const IMAGES_MOST = 4;

export const imageRequestSchema = z
    .object({
        prompt: z.string().trim().min(1).max(32_000),
        model: z.string().trim().max(300).optional(),
        n: z.number().int().min(1).max(IMAGES_MOST).optional(),
        size: z
            .string()
            .regex(/^\d{2,5}x\d{2,5}$/)
            .optional(),
        response_format: z.enum(["url", "b64_json"]).optional(),
        quality: z.string().max(20).optional(),
        style: z.string().max(20).optional(),
        user: z.string().max(256).optional()
    })
    .passthrough();

/** Longest text one speech request may say (OpenAI's own ceiling). */
export const SPEECH_INPUT_MAX = 4096;

export const SPEECH_FORMATS = ["mp3", "opus", "aac", "flac", "wav", "pcm"] as const;
export const SPEECH_MEDIA_TYPES: Record<(typeof SPEECH_FORMATS)[number], string> = {
    mp3: "audio/mpeg",
    opus: "audio/ogg",
    aac: "audio/aac",
    flac: "audio/flac",
    wav: "audio/wav",
    pcm: "audio/pcm"
};

export const speechRequestSchema = z
    .object({
        model: z.string().trim().max(300).optional(),
        input: z.string().min(1).max(SPEECH_INPUT_MAX),
        voice: z.union([z.string().max(100), z.object({ id: z.string().max(100) }).passthrough()]).optional(),
        response_format: z.enum(SPEECH_FORMATS).optional(),
        speed: z.number().min(0.25).max(4).optional(),
        instructions: z.string().max(4096).optional()
    })
    .passthrough();

export const completionRequestSchema = z
    .object({
        model: z.string().trim().min(1).max(300),
        prompt: z.union([z.string(), z.array(z.string()).length(1)]).default(""),
        suffix: z.string().max(200_000).nullish(),
        max_tokens: z.number().int().positive().nullish(),
        temperature: z.number().min(0).max(2).nullish(),
        top_p: z.number().min(0).max(1).nullish(),
        n: z.literal(1).nullish(),
        best_of: z.literal(1).nullish(),
        stream: z.boolean().nullish(),
        stream_options: z.object({ include_usage: z.boolean().optional() }).passthrough().nullish(),
        stop: z.union([z.string(), z.array(z.string()).max(4)]).nullish(),
        presence_penalty: z.number().min(-2).max(2).nullish(),
        frequency_penalty: z.number().min(-2).max(2).nullish(),
        seed: z.number().int().nullish(),
        echo: z.boolean().nullish(),
        logprobs: z.null().optional(),
        user: z.string().max(256).optional()
    })
    .passthrough();
export type CompletionRequest = z.infer<typeof completionRequestSchema>;
