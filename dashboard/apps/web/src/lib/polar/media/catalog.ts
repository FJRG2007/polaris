/**
 * The image and video models Polar offers, with what each can do and what it
 * costs, checked against the providers' own documentation:
 *
 * - developers.openai.com/api/docs/guides/image-generation and /deprecations
 * - aistudio.google.com/docs/image-generation, /omni and /pricing
 * - docs.x.ai (models, images, videos)
 * - fal.ai/models/fal-ai/flux/dev
 *
 * Pure, so the browser can read it too.
 */

export type MediaKind = "image" | "video";

export interface MediaModel {
    kind: MediaKind;
    provider: string;
    model: string;
    /** The name people read. Product names, never translated. */
    name: string;
    /** USD for one picture, or for one second of video. Null when unknown. */
    price: number | null;
    /** Images: whether it can change a picture it is given. */
    edits?: boolean;
    /** Images: takes a mask of the area to change, "alpha" with that area
     *  transparent, "white" with it painted white. Without one the marks are
     *  drawn on a copy of the picture and sent beside it. */
    mask?: "alpha" | "white";
    /** The longest side a picture sent for editing may have. */
    maxSide?: number;
}

export const MEDIA_ASPECTS = ["1:1", "3:2", "2:3", "16:9", "9:16"] as const;
export type MediaAspect = (typeof MEDIA_ASPECTS)[number];
export const VIDEO_ASPECTS: readonly MediaAspect[] = ["16:9", "9:16"];
export const VIDEO_SECONDS: readonly number[] = [4, 6, 8, 10];
export const VIDEO_SECONDS_DEFAULT = 6;
export const MEDIA_PROMPT_MAX = 4000;
export const MEDIA_PINS_MAX = 12;

const openai = (model: string, name: string): MediaModel => ({
    kind: "image",
    provider: "openai",
    model,
    name,
    price: 0.053,
    edits: true,
    mask: "alpha",
    // The largest the editor sends: results come back smaller than this anyway,
    // and it keeps a marked picture and its mask a few megabytes.
    maxSide: 2048
});

const google = (model: string, name: string, price: number): MediaModel => ({
    kind: "image",
    provider: "google-ai",
    model,
    name,
    price,
    edits: true,
    maxSide: 2048
});

const video = (provider: string, model: string, name: string, price: number): MediaModel => ({
    kind: "video",
    provider,
    model,
    name,
    price
});

// i18n-ignore: model ids and product names.
export const MEDIA_MODELS: readonly MediaModel[] = [
    openai("gpt-image-2.5-flare", "GPT Image 2.5 Flare"),
    openai("gpt-image-2.5-sunburst", "GPT Image 2.5 Sunburst"),
    openai("gpt-image-2.6-flare", "GPT Image 2.6 Flare"),
    openai("gpt-image-2.6-sunburst", "GPT Image 2.6 Sunburst"),
    { ...google("gemini-nano-banana-3", "Nano Banana 3", 0.0336), mask: "white" },
    google("gemini-nano-banana-2.1", "Nano Banana 2.1", 0.0336),
    google("gemini-3.1-flash-lite-image", "Gemini 3.1 Flash Lite Image", 0.0336),
    google("gemini-3-pro-image", "Gemini 3 Pro Image", 0.134),
    {
        kind: "image",
        provider: "xai",
        model: "grok-imagine-image-2.0",
        name: "Grok Imagine 2.0",
        price: 0.04,
        edits: true,
        maxSide: 2048
    },
    { kind: "image", provider: "fal", model: "fal-ai/flux/dev", name: "FLUX.1 dev", price: 0.025 },
    video("google-ai", "gemini-omni-1.2-flash", "Gemini Omni 1.2 Flash", 0.07),
    video("xai", "grok-imagine-video-1.5", "Grok Imagine Video 1.5", 0.08),
    video("xai", "grok-imagine-video", "Grok Imagine Video", 0.05)
];

export function mediaModelId(model: Pick<MediaModel, "provider" | "model">): string {
    return `${model.provider}/${model.model}`;
}

export function mediaModel(id: string): MediaModel | null {
    return MEDIA_MODELS.find((entry) => mediaModelId(entry) === id) ?? null;
}

/** The models of one kind a person holds a key for. */
export function usableMediaModels(
    needs: { kind: MediaKind; edit?: boolean },
    held: { has(provider: string): boolean }
): MediaModel[] {
    return MEDIA_MODELS.filter(
        (entry) =>
            entry.kind === needs.kind && held.has(entry.provider) && (!needs.edit || entry.edits)
    );
}

/**
 * The model to use: the first choice that is still there (this request's pick,
 * then the person's default), else the first they can use. A choice that is
 * gone, shut down by its provider or past its key, falls back to a live one
 * from the same provider before any other.
 */
export function pickMediaModel(
    usable: readonly MediaModel[],
    ...choices: readonly (string | null | undefined)[]
): MediaModel | null {
    for (const choice of choices) {
        if (!choice) continue;
        const exact = usable.find((entry) => mediaModelId(entry) === choice);
        if (exact) return exact;
        const sibling = usable.find((entry) => choice.startsWith(`${entry.provider}/`));
        if (sibling) return sibling;
    }
    return usable[0] ?? null;
}
