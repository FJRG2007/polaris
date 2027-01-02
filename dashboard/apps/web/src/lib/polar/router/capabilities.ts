/**
 * What a call needs of a model, and whether a model has it: tools for a call
 * that sends tools, image input for a call that sends images. A routed call
 * only lands on models that can take it; when none can, it is refused with a
 * reason the caller can act on (`no_tool_model`, `no_vision_model`) instead of
 * being sent somewhere that would ignore half of it.
 *
 * Tools: the catalog keeps only models that declare tool calling
 * (`isUsableForAgents` in `model-catalog.ts`), so a catalog model calls tools;
 * a model outside it - a gateway, a local server, a deployment - is given the
 * benefit of the doubt, as Automatic does, unless it is not a conversational
 * model at all (`holdsConversation`). The same for images, when the model was
 * picked; a choice made for the person lands on one known to read them first
 * (`surestFor`).
 *
 * Pure.
 */

import { holdsConversation } from "@/lib/polar/automatic";
import type { PolarModelOption } from "@/lib/polar/models";

/** What one call needs. */
export interface CallNeeds {
    tools: boolean;
    vision: boolean;
}

export const NO_NEEDS: CallNeeds = { tools: false, vision: false };

/** Why no model can take a call. */
export type NeedsRefusal = "no_tool_model" | "no_vision_model";

type Described = Pick<
    PolarModelOption,
    "model" | "name" | "contextTokens" | "outputTokens" | "inputs" | "attachment" | "unlisted"
>;

/** Whether a model calls tools. */
export function supportsTools(option: Described): boolean {
    return holdsConversation(option);
}

/** Whether a model reads images: the catalog says so, or - saying nothing of
 *  what it reads - it takes attachments. */
export function readsImages(option: Pick<PolarModelOption, "inputs" | "attachment">): boolean {
    const inputs = option.inputs ?? [];
    return inputs.length > 0 ? inputs.includes("image") : option.attachment;
}

/** Whether a model can take a call with these needs. */
export function fitsNeeds(option: Described, needs: CallNeeds): boolean {
    if (needs.tools && !supportsTools(option)) return false;
    if (needs.vision && !mayReadImages(option)) return false;
    return true;
}

export const mayReadImages = (option: Described) => readsImages(option) || option.unlisted === true;

/** Of the models that may take a call, the ones known to, when there are any. */
export function surestFor<T extends Described>(options: readonly T[], needs: CallNeeds): T[] {
    const sure = needs.vision ? options.filter(readsImages) : [];
    return sure.length > 0 ? sure : [...options];
}

/** The refusal for a call none of `options` can take, the image one first:
 *  a model that cannot see is the more surprising miss. */
export function needsRefusal(needs: CallNeeds, options: readonly Described[]): NeedsRefusal {
    if (needs.vision && !options.some(mayReadImages)) return "no_vision_model";
    if (needs.tools && !options.some((option) => supportsTools(option))) return "no_tool_model";
    return needs.vision ? "no_vision_model" : "no_tool_model";
}

type ContentPart = { type?: string; mediaType?: string; mimeType?: string; image?: unknown };

/** Whether messages send an image anywhere: an image part, or a file part of
 *  an image type. */
export function sendsImages(messages: ReadonlyArray<{ content: unknown }>): boolean {
    for (const message of messages) {
        if (!Array.isArray(message.content)) continue;
        for (const part of message.content as ContentPart[]) {
            if (part?.type === "image") return true;
            const type = part?.mediaType ?? part?.mimeType;
            if (part?.type === "file" && typeof type === "string" && type.startsWith("image/")) return true;
        }
    }
    return false;
}
