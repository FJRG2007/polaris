/**
 * Request shapes taken from each provider's own documentation: what it refuses
 * is not sent, and what it requires is there.
 */

import { describe, expect, it } from "vitest";
import * as request from "@/lib/polar/quality/provider-request";

const tools = [{ type: "function", function: { name: "read", parameters: {} } }];
const families = (slug: string) => request.familiesOf(slug, "");

describe("DeepSeek and Moonshot with tools", () => {
    const messages = [
        { role: "user", content: "a" },
        { role: "assistant", content: "b" },
        { role: "assistant", content: "c", reasoning_content: "kept" }
    ];

    it("gives every assistant turn a reasoning_content field", () => {
        for (const slug of ["deepseek", "moonshot"]) {
            const sent = request.sanitizeChatBody({ model: "m", tools, messages }, families(slug));
            expect((sent.messages as { reasoning_content?: string }[]).map((entry) => entry.reasoning_content)).toEqual([
                undefined,
                "",
                "kept"
            ]);
        }
    });

    it("leaves a call without tools alone", () => {
        const body = { model: "m", messages };
        expect(request.sanitizeChatBody(body, families("deepseek"))).toBe(body);
    });
});

describe("fields a provider refuses", () => {
    it("drops a message's name for Groq and keeps it for Cerebras", () => {
        const body = { model: "m", messages: [{ role: "user", content: "a", name: "ann" }] };
        expect(request.sanitizeChatBody(body, families("groq")).messages).toEqual([{ role: "user", content: "a" }]);
        expect(request.sanitizeChatBody(body, families("cerebras"))).toBe(body);
    });

    it("drops the penalties for Grok, and stop once it is refused", () => {
        const body = { model: "grok-4", presence_penalty: 1, frequency_penalty: 1, stop: ["x"] };
        expect(request.sanitizeChatBody(body, families("xai"))).toEqual({ model: "grok-4", stop: ["x"] });
        expect(request.retryKind(400, "Argument not supported on this model: stop", body, new Set())).toBe("drop-stop");
    });

    it("asks Cohere for the two efforts it has", () => {
        const sent = request.sanitizeChatBody(
            { model: "command-a", reasoning_effort: "medium", parallel_tool_calls: true },
            families("cohere")
        );
        expect(sent).toEqual({ model: "command-a", reasoning_effort: "high" });
    });

    it("sends no sampling to a Kimi that fixes it", () => {
        const sent = request.sanitizeChatBody({ model: "kimi-k3", temperature: 0.2, top_p: 0.9 }, families("moonshot"));
        expect(sent).toEqual({ model: "kimi-k3" });
    });
});
