import { describe, expect, it } from "vitest";
import { providerRequestFetch, retryKind } from "@/lib/polar/quality/provider-request";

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
