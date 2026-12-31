/**
 * The chat tools that make and change pictures and make videos. The model
 * writes the description; the model that draws is the person's pick for this
 * message or their default, never the chat model's choice. A failure is
 * answered with its code, which the card says in the reader's language.
 *
 * Server-only.
 */

import { z } from "zod";
import { tool, type Schema, type ToolSet } from "ai";
import * as shared from "@/lib/polar/media/shared";
import * as service from "@/lib/polar/media/service";
import type { PolarAccess } from "@/lib/polar/access";
import { polarInputSchema } from "@/lib/polar/tool-input";
import { MEDIA_ASPECTS, MEDIA_PROMPT_MAX, VIDEO_ASPECTS } from "@/lib/polar/media/catalog";

const imageInput = z.object({
    prompt: z
        .string()
        .min(1)
        .max(MEDIA_PROMPT_MAX)
        .describe("What the picture shows, or for an edit what to change."),
    aspect: z.enum(MEDIA_ASPECTS).nullish(),
    edit: z
        .string()
        .uuid()
        .nullish()
        .describe("The mediaId of a picture made earlier in this chat, to change it.")
});

const videoInput = z.object({
    prompt: z.string().min(1).max(MEDIA_PROMPT_MAX),
    aspect: z.enum(["16:9", "9:16"]).nullish(),
    seconds: z.number().int().min(3).max(15).nullish(),
    from: z
        .string()
        .uuid()
        .nullish()
        .describe("The mediaId of a picture in this chat to animate.")
});

const answerOf = (item: shared.MediaItem) => ({
    mediaId: item.id,
    url: item.url,
    note:
        item.kind === "video"
            ? "The video is being made and appears here when ready. Do not call this again for it."
            : "The picture is shown to the person. Do not repeat its address."
});

export function polarMediaTools(context: {
    userId: string;
    access: PolarAccess;
    threadId: string;
    pick: shared.MediaPick | null;
}): ToolSet {
    const actor = { userId: context.userId, access: context.access };
    const picked = (kind: "image" | "video") =>
        context.pick?.kind === kind ? context.pick : null;
    return {
        [shared.POLAR_IMAGE_TOOL]: tool({
            description:
                "Make a picture from a description, or change one made earlier, and show it in your answer. Use it when the person asks for an image, drawing, photo, logo or illustration.",
            inputSchema: polarInputSchema(imageInput) as Schema<z.infer<typeof imageInput>>,
            async execute(input: z.infer<typeof imageInput>, { abortSignal }) {
                const pick = picked("image");
                try {
                    const base = {
                        prompt: input.prompt,
                        model: pick?.model ?? null,
                        threadId: context.threadId,
                        inChat: true,
                        signal: abortSignal
                    };
                    const item = input.edit
                        ? await service.editPicture(actor, input.edit, base)
                        : await service.generatePicture(actor, {
                              ...base,
                              aspect: pick?.aspect ?? input.aspect ?? null
                          });
                    return answerOf(item);
                } catch (error) {
                    return { error: service.mediaFailureCode(error) };
                }
            }
        }),
        [shared.POLAR_VIDEO_TOOL]: tool({
            description:
                "Make a short video from a description, or from a picture in this chat, and show it in your answer. Use it only when the person asks for a video or an animation.",
            inputSchema: polarInputSchema(videoInput) as Schema<z.infer<typeof videoInput>>,
            async execute(input: z.infer<typeof videoInput>) {
                const pick = picked("video");
                const aspect = pick?.aspect ?? input.aspect ?? null;
                try {
                    return answerOf(
                        await service.startVideo(actor, {
                            prompt: input.prompt,
                            model: pick?.model ?? null,
                            aspect: aspect && VIDEO_ASPECTS.includes(aspect) ? aspect : null,
                            seconds: pick?.seconds ?? input.seconds ?? null,
                            sourceId: input.from ?? null,
                            threadId: context.threadId
                        })
                    );
                } catch (error) {
                    return { error: service.mediaFailureCode(error) };
                }
            }
        })
    };
}

/** Which of the two this person can use at all: a kind with no model is not offered. */
export async function offeredMediaTools(context: Parameters<typeof polarMediaTools>[0]): Promise<ToolSet> {
    const { models } = await service.mediaModels(context);
    const all = polarMediaTools(context);
    return Object.fromEntries(
        Object.entries(all).filter(([name]) =>
            models.some(
                (model) => model.kind === (name === shared.POLAR_IMAGE_TOOL ? "image" : "video")
            )
        )
    );
}
