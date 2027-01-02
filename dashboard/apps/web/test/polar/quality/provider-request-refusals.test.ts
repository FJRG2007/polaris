import { describe, expect, it } from "vitest";
import { familiesOf, providerRequestFetch, retryBody, retryKind, sanitizeChatBody } from "@/lib/polar/quality/provider-request";

const none = new Set<never>();

describe("a field the server refuses", () => {
    it("is read from the refusal's own words", () => {
        expect(retryKind(400, "Unrecognized request argument: stream_options", { stream_options: {} }, none)).toBe(
            "drop-stream-options"
        );
        expect(
            retryKind(400, "'reasoning_effort' value 'xhigh' is not supported", { reasoning_effort: "xhigh" }, none)
        ).toBe("lower-effort");
        expect(
            retryKind(400, "This model does not support parameter reasoningEffort", { reasoning_effort: "high" }, none)
        ).toBe("drop-effort");
        expect(
            retryKind(400, "Unsupported value: 'temperature' does not support 0.2", { temperature: 0.2 }, none)
        ).toBe("drop-temperature");
        expect(retryKind(400, "the context is too long", { temperature: 0.2 }, none)).toBeNull();
    });

    it("is dropped and the call asked again", async () => {
        const seen: Record<string, unknown>[] = [];
        const base = (async (_url: unknown, init?: RequestInit) => {
            const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
            seen.push(body);
            if ("stream_options" in body) return new Response("unknown field stream_options", { status: 400 });
            return new Response('{"choices":[]}', { headers: { "content-type": "application/json" } });
        }) as typeof fetch;
        const send = providerRequestFetch("somewhere", base);
        const response = await send("https://example.test/v1/chat/completions", {
            method: "POST",
            body: JSON.stringify({ model: "m", stream_options: { include_usage: true } })
        });
        expect(response.status).toBe(200);
        expect(seen).toHaveLength(2);
        expect("stream_options" in seen[1]!).toBe(false);
    });
});

describe("Cerebras gpt-oss, which takes tools or a response format", () => {
    const families = familiesOf("cerebras", "https://api.cerebras.ai/v1/chat/completions");
    const body = {
        model: "gpt-oss-120b",
        messages: [{ role: "user", content: "hi" }],
        tools: [{ type: "function", function: { name: "look" } }],
        response_format: { type: "json_schema", json_schema: { name: "v", schema: { type: "object" } } }
    };

    it("keeps the tools and asks for the shape in words", () => {
        const out = sanitizeChatBody(body, families) as typeof body;
        expect(out.tools).toHaveLength(1);
        expect(out.response_format).toBeUndefined();
        expect(out.messages[0]).toMatchObject({ role: "system", content: expect.stringContaining('{"type":"object"}') });
        expect(out.messages[1]).toEqual(body.messages[0]);
    });

    it("keeps the format when no tool may be called", () => {
        const out = sanitizeChatBody({ ...body, tool_choice: "none" }, families);
        expect(out.tools).toBeUndefined();
        expect(out.response_format).toEqual(body.response_format);
    });

    it("leaves other models of theirs alone", () => {
        const other = { ...body, model: "llama-4" };
        expect(sanitizeChatBody(other, families)).toBe(other);
    });
});

describe("limits of the accounts that serve many models", () => {
    const tool = (name: string) => ({ type: "function", function: { name } });
    const many = Array.from({ length: 40 }, (_, index) => tool(`t${index}`));

    it("sends Databricks 32 tools, the called one among them", () => {
        const body = { model: "llama", tools: many, messages: [{ role: "assistant", tool_calls: [tool("t39")] }] };
        const out = sanitizeChatBody(body, familiesOf("databricks", "")) as typeof body;
        expect(out.tools).toHaveLength(32);
        expect(out.tools.at(-1)).toEqual(tool("t39"));
    });

    it("gives a Cortex model without tools the conversation in words", () => {
        const families = familiesOf("snowflake-cortex", "");
        const body = {
            model: "llama3.3-70b",
            tools: [tool("look")],
            messages: [
                { role: "assistant", content: null, tool_calls: [tool("look")] },
                { role: "tool", tool_call_id: "a", content: "seen" }
            ]
        };
        const out = sanitizeChatBody(body, families);
        expect(out.tools).toBeUndefined();
        expect(out.messages).toEqual([
            { role: "assistant", content: "[called look]" },
            { role: "user", content: "[tool result]\nseen" }
        ]);
        const claude = { ...body, model: "claude-sonnet-4-5" };
        expect(sanitizeChatBody(claude, families)).toBe(claude);
    });

    it("asks a server without tools again in words, keeping pictures", () => {
        const picture = [{ type: "image_url", image_url: { url: "data:," } }];
        const body = { tools: [tool("look")], messages: [{ role: "user", content: picture }] };
        const said = '"auto" tool choice requires --enable-auto-tool-choice and --tool-call-parser to be set';
        expect(retryKind(400, said, body, none)).toBe("words-only");
        const out = retryBody(body, "words-only");
        expect(out.tools).toBeUndefined();
        expect(out.messages).toEqual(body.messages);
    });

    it("tells a model that cannot see that there was a picture, keeping the tools", () => {
        const body = {
            tools: [tool("look")],
            messages: [
                {
                    role: "user",
                    content: [
                        { type: "text", text: "What is this?" },
                        { type: "image_url", image_url: { url: "data:," } }
                    ]
                }
            ]
        };
        for (const said of [
            "No endpoints found that support image input",
            "Invalid content type. image_url is only supported by certain models: not supported",
            "m is not a multimodal model"
        ])
            expect(retryKind(400, said, body, none), said).toBe("drop-pictures");
        const out = retryBody(body, "drop-pictures");
        expect(out.tools).toBe(body.tools);
        expect(out.messages).toEqual([
            { role: "user", content: "What is this?\n[an image this model cannot read]" }
        ]);
        expect(retryKind(400, "invalid image: too large", body, none)).toBeNull();
        expect(retryKind(400, "image input is not supported", { messages: [] }, none)).toBeNull();
    });

    it("asks LM Studio for a JSON object as a schema", () => {
        const body = { response_format: { type: "json_object" } };
        const said = "'response_format.type' must be 'json_schema' or 'text'";
        expect(retryKind(400, said, body, none)).toBe("object-as-schema");
    });
});
