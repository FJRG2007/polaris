import { describe, expect, it } from "vitest";
import { modelFromAddress, polarChatHref } from "@/lib/polar/chat-link";

describe("chat link", () => {
    it("round-trips a model id that holds slashes", () => {
        const href = polarChatHref("openrouter", "meta/llama-4:free");
        const raw = new URL(href, "http://x").searchParams.get("model");
        expect(href.startsWith("/polar?new=1&model=")).toBe(true);
        expect(modelFromAddress(raw)).toMatchObject({ provider: "openrouter", model: "meta/llama-4:free", payer: null });
    });

    it("reads nothing from a malformed address", () => {
        expect(modelFromAddress(null)).toBeNull();
        expect(modelFromAddress("")).toBeNull();
        expect(modelFromAddress("openai")).toBeNull();
        expect(modelFromAddress("/gpt")).toBeNull();
        expect(modelFromAddress("openai/")).toBeNull();
    });
});
