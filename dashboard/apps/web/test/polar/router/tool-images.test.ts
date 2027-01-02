/** A picture a tool answered with reaches a model whose tool results are text. */

import { describe, expect, it } from "vitest";
import type { LanguageModelV4Prompt } from "@ai-sdk/provider";
import { picturesAfterResults, sendsToolImages } from "@/lib/polar/router/tool-images";
import { responsesToModelMessages } from "@/lib/polar/compat/responses-request";

const result = (id: string, value: unknown[]) => ({
    role: "tool",
    content: [{ type: "tool-result", toolCallId: id, toolName: "look", output: { type: "content", value } }]
});
const shot = { type: "file", data: { type: "data", data: "AAAA" }, mediaType: "image/png" };
const prompt = [
    { role: "user", content: [{ type: "text", text: "Look" }] },
    result("a", [{ type: "text", text: "A window" }, shot]),
    result("b", [{ type: "text", text: "Nothing" }]),
    { role: "assistant", content: [{ type: "text", text: "Seen" }] }
] as unknown as LanguageModelV4Prompt;

describe("a tool's picture", () => {
    it("follows the last result of the turn, and is never spelled out", () => {
        const sent = picturesAfterResults(prompt, true);
        expect(sent.map((message) => message.role)).toEqual(["user", "tool", "tool", "user", "assistant"]);
        expect(JSON.stringify(sent.slice(1, 3))).not.toContain("AAAA");
        expect(JSON.stringify(sent[1])).toContain("A window");
        expect((sent[3]!.content as unknown[])[1]).toEqual(shot);
    });

    it("is only mentioned to a model that reads none", () => {
        const sent = picturesAfterResults(prompt, false);
        expect(sent).toHaveLength(4);
        expect(JSON.stringify(sent)).not.toContain("AAAA");
    });

    it("has a turn between on Mistral, which refuses the two together", () => {
        const roles = picturesAfterResults(prompt, true, "mistral.chat").map((message) => message.role);
        expect(roles).toEqual(["user", "tool", "tool", "assistant", "user", "assistant"]);
    });

    it("stays in the result where the provider takes it there", () => {
        for (const name of ["anthropic.messages", "google.generative-ai", "openai.responses", "amazon-bedrock"])
            expect(sendsToolImages(name)).toBe(true);
        for (const name of ["openai.chat", "google-ai.chat", "groq.chat", "deepseek.chat", "mistral.chat"])
            expect(sendsToolImages(name)).toBe(false);
    });

    it("arrives from Codex as a picture", () => {
        const sent = responsesToModelMessages({
            instructions: null,
            input: [
                { type: "function_call", call_id: "c", name: "view_image", arguments: "{}" },
                {
                    type: "function_call_output",
                    call_id: "c",
                    output: [{ type: "input_image", image_url: "data:image/png;base64,AAAA" }]
                }
            ]
        } as never);
        expect((sent.at(-1)!.content as { output: unknown }[])[0]!.output).toEqual({ type: "content", value: [shot] });
    });
});
