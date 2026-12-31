/**
 * What the browser and the server both say about a picture or video Polar made.
 * Pure.
 */

import { z } from "zod";
import type { MediaKind } from "@/lib/polar/media/catalog";
import { MEDIA_ASPECTS, MEDIA_PROMPT_MAX } from "@/lib/polar/media/catalog";

/** The chat tools that make them. */
export const POLAR_IMAGE_TOOL = "polar_image";
export const POLAR_VIDEO_TOOL = "polar_video";

export const MEDIA_ERRORS = [
    "no_model",
    "limit",
    "rate",
    "busy_jobs",
    "not_found",
    "invalid",
    "too_large",
    "rejected",
    "rule",
    "key",
    "busy",
    "failed",
    "timeout",
    "interrupted",
    "storage"
] as const;
export type MediaErrorCode = (typeof MEDIA_ERRORS)[number];

export function mediaErrorCode(value: unknown): MediaErrorCode {
    return (MEDIA_ERRORS as readonly string[]).includes(value as string)
        ? (value as MediaErrorCode)
        : "failed";
}

export interface MediaItem {
    id: string;
    rootId: string;
    parentId: string | null;
    /** Made by an answer in a chat. */
    inChat: boolean;
    kind: MediaKind;
    operation: "generate" | "edit" | "upload";
    status: "running" | "done" | "failed" | "cancelled";
    provider: string;
    model: string;
    modelName: string;
    prompt: string;
    aspect: string | null;
    seconds: number | null;
    progress: number | null;
    failure: string | null;
    costUsd: number | null;
    createdAt: string;
    url: string | null;
}

/** What a chat tool answers, and what the card in the answer is drawn from. */
export const mediaToolOutputSchema = z.union([
    z.object({ mediaId: z.string().uuid(), url: z.string().nullable().default(null) }),
    z.object({ error: z.string() })
]);

/** A pick made in the composer for one message: make exactly this. */
export const mediaPickSchema = z.object({
    kind: z.enum(["image", "video"]),
    model: z.string().max(200).nullable().default(null),
    aspect: z.enum(MEDIA_ASPECTS).nullable().default(null),
    seconds: z.number().int().min(3).max(15).nullable().default(null)
});
export type MediaPick = z.infer<typeof mediaPickSchema>;

const PNG_MAX_CHARS = 16 * 1024 * 1024;
const png = z
    .string()
    .max(PNG_MAX_CHARS)
    .regex(/^[A-Za-z0-9+/]+={0,2}$/);

const prompt = z.string().trim().min(1).max(MEDIA_PROMPT_MAX);
const model = z.string().max(200).nullable().default(null);

export const mediaRequestSchema = z.discriminatedUnion("action", [
    z.object({
        action: z.literal("image"),
        prompt,
        model,
        aspect: z.enum(MEDIA_ASPECTS).nullable().default(null)
    }),
    z.object({
        action: z.literal("video"),
        prompt,
        model,
        aspect: z.enum(MEDIA_ASPECTS).nullable().default(null),
        seconds: z.number().int().min(3).max(15).nullable().default(null),
        /** A picture already made or uploaded, to bring to life. */
        sourceId: z.string().uuid().nullable().default(null)
    }),
    /** A picture attached to a chat, opened to be edited. */
    z.object({ action: z.literal("import"), attachmentId: z.string().uuid() })
]);

export const mediaEditSchema = z.object({
    prompt,
    model,
    /** The picture as the editor drew it: PNG, base64. */
    base: png,
    /** The marked area in the chosen model's convention. */
    mask: png.nullable().default(null),
    /** The picture with the marks drawn on it. */
    marked: png.nullable().default(null)
});
export type MediaEditInput = z.infer<typeof mediaEditSchema>;

export const mediaSettingsSchema = z
    .object({
        imageModel: z.string().max(200).nullable(),
        editModel: z.string().max(200).nullable(),
        videoModel: z.string().max(200).nullable()
    })
    .partial();

/** The width and height a PNG says it has, or null when it is not one. */
export function pngSize(bytes: Uint8Array): { width: number; height: number } | null {
    const signature = [137, 80, 78, 71, 13, 10, 26, 10];
    if (bytes.length < 24 || !signature.every((byte, index) => bytes[index] === byte)) return null;
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    return { width: view.getUint32(16), height: view.getUint32(20) };
}

/**
 * What an answer's card shows: what it made, or the newest version somebody
 * made of that in the editor. Versions another answer made stay on its card.
 */
export function shownOnCard(item: MediaItem, versions: readonly MediaItem[]): MediaItem {
    const chain = new Set([item.id]);
    let shown = versions.find((version) => version.id === item.id) ?? item;
    for (const version of versions) {
        if (!version.parentId || !chain.has(version.parentId) || version.inChat) continue;
        chain.add(version.id);
        if (version.status === "done") shown = version;
    }
    return shown;
}

/** The aspect an image tool or card shows before the picture is there. */
export function aspectRatio(aspect: string | null | undefined, kind: MediaKind): string {
    const [width, height] = (aspect ?? (kind === "video" ? "16:9" : "1:1")).split(":");
    return `${width} / ${height}`;
}
