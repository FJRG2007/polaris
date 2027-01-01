/**
 * The calls to the image and video providers, over their documented REST
 * shapes. Every request goes through the vetted fetch (`safe-fetch.ts`), and
 * every address a provider answers with is checked the same way before it is
 * read.
 *
 * Server-only.
 */

import { z } from "zod";
import { generateImage } from "ai";
import { createFal } from "@ai-sdk/fal";
import { configuredRequest, readCapped } from "@/lib/safe-fetch";
import type { MediaAspect, MediaKind, MediaModel } from "@/lib/polar/media/catalog";

/** The platform's response and the fetch library's differ only in their types. */
type Capped = Parameters<typeof readCapped>[0];

const OPENAI = "https://api.openai.com/v1";
const GOOGLE = "https://generativelanguage.googleapis.com/v1beta";
const XAI = "https://api.x.ai/v1";

/** How long one picture may take, and one video. */
const IMAGE_TIMEOUT_MS = 5 * 60_000;
const VIDEO_TIMEOUT_MS = 12 * 60_000;
export const IMAGE_BYTES_MAX = 30 * 1024 * 1024;
export const VIDEO_BYTES_MAX = 150 * 1024 * 1024;

export type MediaFailure =
    "rejected" | "key" | "busy" | "failed" | "too_large" | "timeout" | "interrupted";

/** A failure the person can be told in words; never the provider's own text. */
export class MediaError extends Error {
    constructor(
        readonly code: MediaFailure,
        detail?: string
    ) {
        super(detail ?? code);
        this.name = "MediaError";
    }
}

export function failureOfStatus(status: number): MediaFailure {
    if (status === 401 || status === 403) return "key";
    if (status === 429) return "busy";
    if (status === 400 || status === 422) return "rejected";
    return "failed";
}

export interface MediaFile {
    bytes: Uint8Array;
    mediaType: string;
}

export interface ImageAsk {
    model: MediaModel;
    apiKey: string;
    prompt: string;
    aspect: MediaAspect | null;
    /** The picture to change, when this is an edit. */
    source?: MediaFile | null;
    /** A mask in the model's own convention, for a model that takes one. */
    mask?: MediaFile | null;
    /** The picture with the person's marks drawn on it. */
    marked?: MediaFile | null;
    signal?: AbortSignal;
}

export interface ImageAnswer extends MediaFile {
    /** What the provider's own token counts come to; null when it gives none. */
    costUsd: number | null;
    tokens?: { input: number; output: number };
}

async function send(
    address: string,
    init: RequestInit,
    timeoutMs: number,
    signal?: AbortSignal
): Promise<unknown> {
    const response = await configuredRequest(
        address,
        { ...init, signal, timeoutMs },
        { allowPrivate: false }
    );
    // Base64 of the largest file taken, and the JSON around it.
    const body = await readCapped(response as unknown as Capped, Math.ceil(VIDEO_BYTES_MAX * 1.4));
    const text = body ? new TextDecoder().decode(body) : "";
    if (!response.ok) {
        console.error("polar media: provider answered", response.status, text.slice(0, 500));
        throw new MediaError(failureOfStatus(response.status));
    }
    if (!body) throw new MediaError("too_large");
    try {
        return JSON.parse(text);
    } catch {
        throw new MediaError("failed", "unreadable answer");
    }
}

/** A file at an address a provider answered with, redirects checked one by one. */
export async function downloadMedia(
    address: string,
    headers: Record<string, string>,
    maxBytes: number,
    signal?: AbortSignal
): Promise<Uint8Array> {
    let url = address;
    let sent = headers;
    for (let hop = 0; hop < 4; hop++) {
        const response = await configuredRequest(
            url,
            { headers: sent, signal, timeoutMs: VIDEO_TIMEOUT_MS },
            { allowPrivate: false }
        );
        const moved = response.status >= 300 && response.status < 400;
        const next = moved ? response.headers.get("location") : null;
        if (next) {
            const target = new URL(next, url);
            // A key never follows to another host.
            if (target.host !== new URL(url).host) sent = {};
            url = target.href;
            continue;
        }
        if (!response.ok) throw new MediaError(failureOfStatus(response.status));
        const bytes = await readCapped(response as unknown as Capped, maxBytes);
        if (!bytes) throw new MediaError("too_large");
        return bytes;
    }
    throw new MediaError("failed", "too many redirects");
}

const base64 = (bytes: Uint8Array) => Buffer.from(bytes).toString("base64");
const fromBase64 = (data: string) => new Uint8Array(Buffer.from(data, "base64"));
const dataUrl = (file: MediaFile) => `data:${file.mediaType};base64,${base64(file.bytes)}`;

/** What the pictures are, told to a model that gets the marks as a picture. */
export const MARKED_NOTE =
    "The second image is a copy of the first with the person's marks drawn on it, showing where to make changes. Edit the first image only, and never draw the marks in the result.";

// --- OpenAI ------------------------------------------------------------------

/** Sizes within what the OpenAI image models document. */
const OPENAI_SIZES: Record<MediaAspect, string> = {
    "1:1": "1024x1024",
    "3:2": "1536x1024",
    "2:3": "1024x1536",
    "16:9": "1536x864",
    "9:16": "864x1536"
};

const openaiSchema = z.object({
    data: z.array(z.object({ b64_json: z.string() })).min(1),
    usage: z
        .object({
            output_tokens: z.number(),
            input_tokens_details: z
                .object({ image_tokens: z.number().default(0), text_tokens: z.number().default(0) })
                .optional()
        })
        .optional()
});

/** USD per million tokens: image output 30, image input 8, text input 5. */
export function openaiCost(usage: z.infer<typeof openaiSchema>["usage"]): number | null {
    if (!usage) return null;
    const input = usage.input_tokens_details;
    return (
        (usage.output_tokens * 30 +
            (input?.image_tokens ?? 0) * 8 +
            (input?.text_tokens ?? 0) * 5) /
        1_000_000
    );
}

async function openaiImage(ask: ImageAsk): Promise<ImageAnswer> {
    const auth = { authorization: `Bearer ${ask.apiKey}` };
    let raw: unknown;
    if (ask.source) {
        const form = new FormData();
        const picture = (file: MediaFile) => new Blob([file.bytes], { type: file.mediaType });
        form.set("model", ask.model.model);
        form.set("prompt", ask.marked ? `${MARKED_NOTE}\n\n${ask.prompt}` : ask.prompt);
        form.set("quality", "high");
        form.append("image[]", picture(ask.source), "image.png");
        if (ask.marked) form.append("image[]", picture(ask.marked), "marks.png");
        if (ask.mask) form.set("mask", picture(ask.mask), "mask.png");
        // Encoded here: the vetted fetch is another package's, and takes bytes.
        const encoded = new Response(form);
        raw = await send(
            `${OPENAI}/images/edits`,
            {
                method: "POST",
                headers: { ...auth, "content-type": encoded.headers.get("content-type")! },
                body: new Uint8Array(await encoded.arrayBuffer())
            },
            IMAGE_TIMEOUT_MS,
            ask.signal
        );
    } else {
        raw = await send(
            `${OPENAI}/images/generations`,
            {
                method: "POST",
                headers: { ...auth, "content-type": "application/json" },
                body: JSON.stringify({
                    model: ask.model.model,
                    prompt: ask.prompt,
                    quality: "high",
                    ...(ask.aspect && { size: OPENAI_SIZES[ask.aspect] })
                })
            },
            IMAGE_TIMEOUT_MS,
            ask.signal
        );
    }
    const parsed = openaiSchema.safeParse(raw);
    if (!parsed.success) throw new MediaError("failed", "unexpected answer");
    return {
        bytes: fromBase64(parsed.data.data[0]!.b64_json),
        mediaType: "image/png",
        costUsd: openaiCost(parsed.data.usage),
        ...(parsed.data.usage && {
            tokens: {
                input:
                    (parsed.data.usage.input_tokens_details?.image_tokens ?? 0) +
                    (parsed.data.usage.input_tokens_details?.text_tokens ?? 0),
                output: parsed.data.usage.output_tokens
            }
        })
    };
}

// --- Google ------------------------------------------------------------------

const interactionSchema = z.object({
    steps: z.array(
        z.object({
            type: z.string(),
            content: z
                .array(
                    z.object({
                        type: z.string(),
                        data: z.string().optional(),
                        uri: z.string().optional(),
                        mime_type: z.string().optional()
                    })
                )
                .optional()
        })
    )
});

/** The file of one kind a finished interaction holds. */
export function interactionOutput(raw: unknown, type: MediaKind) {
    const parsed = interactionSchema.safeParse(raw);
    if (!parsed.success) return null;
    return (
        parsed.data.steps
            .filter((step) => step.type === "model_output")
            .flatMap((step) => step.content ?? [])
            .find((part) => part.type === type && (part.data || part.uri)) ?? null
    );
}

async function googleImage(ask: ImageAsk): Promise<ImageAnswer> {
    const part = (file: MediaFile, role?: "base_image" | "mask") => ({
        type: "image",
        mime_type: file.mediaType,
        data: base64(file.bytes),
        ...(role && { annotations: [{ type: "image_metadata", reference_type: role }] })
    });
    const pictures = !ask.source
        ? []
        : ask.mask
          ? [part(ask.source, "base_image"), part(ask.mask, "mask")]
          : [part(ask.source), ...(ask.marked ? [part(ask.marked)] : [])];
    const raw = await send(
        `${GOOGLE}/interactions`,
        {
            method: "POST",
            headers: {
                "x-goog-api-key": ask.apiKey,
                "content-type": "application/json",
                "api-revision": "2026-05-20"
            },
            body: JSON.stringify({
                model: ask.model.model,
                input: [
                    ...pictures,
                    {
                        type: "text",
                        text: ask.marked ? `${MARKED_NOTE}\n\n${ask.prompt}` : ask.prompt
                    }
                ],
                ...(ask.mask && { response_modalities: ["text", "image"] }),
                response_format: {
                    type: "image",
                    mime_type: "image/png",
                    image_size: "1K",
                    ...(!ask.source && ask.aspect && { aspect_ratio: ask.aspect })
                }
            })
        },
        IMAGE_TIMEOUT_MS,
        ask.signal
    );
    const found = interactionOutput(raw, "image");
    // No picture in a good answer is the model declining.
    if (!found?.data) throw new MediaError("rejected");
    return {
        bytes: fromBase64(found.data),
        mediaType: found.mime_type ?? "image/png",
        costUsd: null
    };
}

// --- xAI ---------------------------------------------------------------------

const xaiImageSchema = z.object({
    data: z
        .array(
            z.object({
                b64_json: z.string().nullish(),
                url: z.string().nullish(),
                mime_type: z.string().nullish()
            })
        )
        .min(1)
});

async function xaiImage(ask: ImageAsk): Promise<ImageAnswer> {
    const reference = (file: MediaFile) => ({ type: "image_url", url: dataUrl(file) });
    const pictures = !ask.source
        ? {}
        : ask.marked
          ? { images: [reference(ask.source), reference(ask.marked)] }
          : { image: reference(ask.source) };
    const prompt = ask.marked
        ? `<IMAGE_1> is a copy of <IMAGE_0> with marks showing where to change it. Edit <IMAGE_0> only and never draw the marks. ${ask.prompt}`
        : ask.prompt;
    const raw = await send(
        `${XAI}/images/${ask.source ? "edits" : "generations"}`,
        {
            method: "POST",
            headers: {
                authorization: `Bearer ${ask.apiKey}`,
                "content-type": "application/json"
            },
            body: JSON.stringify({
                model: ask.model.model,
                prompt,
                response_format: "b64_json",
                ...(!ask.source && ask.aspect && { aspect_ratio: ask.aspect }),
                ...pictures
            })
        },
        IMAGE_TIMEOUT_MS,
        ask.signal
    );
    const parsed = xaiImageSchema.safeParse(raw);
    if (!parsed.success) throw new MediaError("failed", "unexpected answer");
    const first = parsed.data.data[0]!;
    const bytes = first.b64_json
        ? fromBase64(first.b64_json)
        : first.url
          ? await downloadMedia(first.url, {}, IMAGE_BYTES_MAX, ask.signal)
          : null;
    if (!bytes) throw new MediaError("rejected");
    return { bytes, mediaType: first.mime_type ?? "image/jpeg", costUsd: null };
}

async function falImage(ask: ImageAsk): Promise<ImageAnswer> {
    if (ask.source) throw new MediaError("rejected");
    const result = await generateImage({
        model: createFal({ apiKey: ask.apiKey }).image(ask.model.model),
        prompt: ask.prompt,
        ...(ask.aspect && { aspectRatio: ask.aspect }),
        maxRetries: 0,
        abortSignal: ask.signal
    });
    return {
        bytes: result.image.uint8Array,
        mediaType: result.image.mediaType || "image/png",
        costUsd: null
    };
}

const IMAGE_CALLS: Record<string, (ask: ImageAsk) => Promise<ImageAnswer>> = {
    openai: openaiImage,
    "google-ai": googleImage,
    xai: xaiImage,
    fal: falImage
};

export async function requestImage(ask: ImageAsk): Promise<ImageAnswer> {
    const call = IMAGE_CALLS[ask.model.provider];
    if (!call) throw new MediaError("failed", "unknown provider");
    return call(ask);
}

// --- Video -------------------------------------------------------------------

export interface VideoAsk {
    model: MediaModel;
    apiKey: string;
    prompt: string;
    aspect: MediaAspect;
    seconds: number;
    /** The picture to bring to life, when there is one. */
    source?: MediaFile | null;
    signal?: AbortSignal;
}

const xaiStartSchema = z.object({ request_id: z.string().min(1).max(200) });
const xaiStatusSchema = z.object({
    status: z.string(),
    progress: z.number().nullish(),
    video: z.object({ url: z.string() }).nullish()
});

/** Start a video at xAI, which answers with a job to ask about. */
export async function startXaiVideo(ask: VideoAsk): Promise<string> {
    const raw = await send(
        `${XAI}/videos/generations`,
        {
            method: "POST",
            headers: {
                authorization: `Bearer ${ask.apiKey}`,
                "content-type": "application/json"
            },
            body: JSON.stringify({
                model: ask.model.model,
                prompt: ask.prompt,
                duration: ask.seconds,
                aspect_ratio: ask.aspect,
                resolution: "720p",
                ...(ask.source && { image: { url: dataUrl(ask.source) } })
            })
        },
        IMAGE_TIMEOUT_MS,
        ask.signal
    );
    const parsed = xaiStartSchema.safeParse(raw);
    if (!parsed.success) throw new MediaError("failed", "no job");
    return parsed.data.request_id;
}

export type VideoState =
    | { state: "pending"; progress: number | null }
    | { state: "done"; url: string }
    | { state: "failed" };

export async function xaiVideoState(
    apiKey: string,
    job: string,
    signal?: AbortSignal
): Promise<VideoState> {
    const raw = await send(
        `${XAI}/videos/${encodeURIComponent(job)}`,
        { headers: { authorization: `Bearer ${apiKey}` } },
        30_000,
        signal
    );
    const parsed = xaiStatusSchema.safeParse(raw);
    if (!parsed.success) throw new MediaError("failed", "unexpected answer");
    const { status, progress, video } = parsed.data;
    if (status === "done" && video) return { state: "done", url: video.url };
    if (status === "pending") return { state: "pending", progress: progress ?? null };
    return { state: "failed" };
}

const googleFileSchema = z.object({ state: z.string() });

/** The file id in the address Gemini answers a video with. */
export function googleFileId(uri: string): string | null {
    return /\/files\/([a-z0-9-]{1,100})(?::download)?(?:\?|$)/i.exec(uri)?.[1] ?? null;
}

/** A video from Gemini: one long request, then the file it names. */
export async function googleVideo(
    ask: VideoAsk,
    pause: (ms: number) => Promise<void>
): Promise<Uint8Array> {
    const headers = { "x-goog-api-key": ask.apiKey };
    const input = ask.source
        ? [
              { type: "image", mime_type: ask.source.mediaType, data: base64(ask.source.bytes) },
              { type: "text", text: ask.prompt }
          ]
        : ask.prompt;
    const raw = await send(
        `${GOOGLE}/interactions`,
        {
            method: "POST",
            headers: { ...headers, "content-type": "application/json" },
            body: JSON.stringify({
                model: ask.model.model,
                input,
                response_format: {
                    type: "video",
                    aspect_ratio: ask.aspect,
                    resolution: "720p",
                    duration: `${ask.seconds}s`,
                    delivery: "uri"
                }
            })
        },
        VIDEO_TIMEOUT_MS,
        ask.signal
    );
    const found = interactionOutput(raw, "video");
    if (found?.data) return fromBase64(found.data);
    const id = found?.uri ? googleFileId(found.uri) : null;
    if (!id) throw new MediaError("rejected");
    // The address is rebuilt from the id, so the key only goes to Google.
    for (let attempt = 0; attempt < 120; attempt++) {
        const file = googleFileSchema.safeParse(
            await send(`${GOOGLE}/files/${id}`, { headers }, 30_000, ask.signal)
        );
        if (!file.success || file.data.state === "FAILED") throw new MediaError("failed");
        if (file.data.state === "ACTIVE") {
            return downloadMedia(
                `${GOOGLE}/files/${id}:download?alt=media`,
                headers,
                VIDEO_BYTES_MAX,
                ask.signal
            );
        }
        await pause(5000);
    }
    throw new MediaError("timeout");
}
