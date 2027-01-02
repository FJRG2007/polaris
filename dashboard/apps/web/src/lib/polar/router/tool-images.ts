/**
 * The pictures a tool answered with (a screenshot, a page), for the providers
 * whose tool results are text. Their clients write the whole result out as
 * JSON, so a picture went as its base64 spelled out: thousands of tokens the
 * model cannot see. Here the words stay in the result and the pictures follow
 * it as the person's, which is how those APIs take one; a model that reads no
 * images is told there was one. Pure.
 */

import type {
    LanguageModelV4FilePart,
    LanguageModelV4Message,
    LanguageModelV4Prompt
} from "@ai-sdk/provider";
import type { LanguageModelMiddleware } from "ai";

/** The clients that send a picture inside a tool's result, by provider name. */
const NATIVE = /^(anthropic|google|vertex|amazon-bedrock)(\.|$)|\.anthropic\.messages$|\.responses$/;
/** Mistral refuses a person's message right after a tool's result. */
const NEEDS_TURN = /^mistral(\.|$)/;

export const sendsToolImages = (provider: string): boolean => NATIVE.test(provider);

type ToolMessage = Extract<LanguageModelV4Message, { role: "tool" }>;

function withoutPictures(
    message: ToolMessage,
    reads: boolean
): { message: ToolMessage; pictures: LanguageModelV4FilePart[] } {
    const pictures: LanguageModelV4FilePart[] = [];
    const content = message.content.map((part) => {
        if (part.type !== "tool-result" || part.output.type !== "content") return part;
        const lines = part.output.value.map((piece) => {
            if (piece.type === "text") return piece.text;
            if (piece.type !== "file") return "";
            if (!reads || !piece.mediaType.startsWith("image")) return "[A file this model cannot read]";
            pictures.push({ type: "file", data: piece.data, mediaType: piece.mediaType });
            return "[The picture is in the next message]";
        });
        return { ...part, output: { type: "text" as const, value: lines.filter(Boolean).join("\n") } };
    });
    return { message: { ...message, content }, pictures };
}

/** The prompt with no picture left inside a tool's result. */
export function picturesAfterResults(
    prompt: LanguageModelV4Prompt,
    reads: boolean,
    provider = ""
): LanguageModelV4Prompt {
    const out: LanguageModelV4Prompt = [];
    let waiting: LanguageModelV4FilePart[] = [];
    // Every result of a turn has to come right after its calls, so the pictures
    // wait for the last one.
    const settle = () => {
        if (waiting.length === 0) return;
        if (NEEDS_TURN.test(provider))
            out.push({ role: "assistant", content: [{ type: "text", text: "Let me look at it." }] });
        out.push({
            role: "user",
            content: [{ type: "text", text: "What the tools above showed:" }, ...waiting]
        });
        waiting = [];
    };
    for (const message of prompt) {
        if (message.role !== "tool") {
            settle();
            out.push(message);
            continue;
        }
        const split = withoutPictures(message, reads);
        out.push(split.message);
        waiting.push(...split.pictures);
    }
    settle();
    return out;
}

/** For the model of one step; `reads` is whether it takes images at all. */
export function toolImagesMiddleware(reads: boolean): LanguageModelMiddleware {
    return {
        transformParams: async ({ params, model }) =>
            sendsToolImages(model.provider)
                ? params
                : { ...params, prompt: picturesAfterResults(params.prompt, reads, model.provider) }
    };
}
