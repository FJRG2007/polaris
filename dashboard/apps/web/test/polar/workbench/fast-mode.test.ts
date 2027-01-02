import { describe, expect, it } from "vitest";
import { offersFastMode } from "@/lib/polar/fast-mode";

const on = { cli: "claude", place: "local", provider: "anthropic", model: "claude-opus-5-5" };

describe("which session may be switched to fast mode", () => {
    it("offers it for the models Anthropic documents it for", () => {
        expect(offersFastMode(on)).toBe(true);
        expect(offersFastMode({ ...on, model: "claude-fable-5-2[1m]" })).toBe(true);
        expect(offersFastMode({ ...on, model: "claude-opus-5-20270101" })).toBe(true);
    });

    it("offers it for Codex in Chat, on a model Codex lists it for", () => {
        const codex = { ...on, cli: "codex", provider: "openai", model: "gpt-5.6", surface: "chat" };
        expect(offersFastMode({ ...codex, listed: true })).toBe(true);
        expect(offersFastMode({ ...codex, listed: false })).toBe(false);
        expect(offersFastMode({ ...codex, listed: true, surface: "terminal" })).toBe(false);
        expect(offersFastMode({ ...codex, listed: true, place: "computer" })).toBe(false);
    });

    it("keeps it away from anything else", () => {
        expect(offersFastMode({ ...on, model: "claude-opus-5-6" })).toBe(false);
        expect(offersFastMode({ ...on, model: null })).toBe(false);
        expect(offersFastMode({ ...on, provider: "openrouter" })).toBe(false);
        expect(offersFastMode({ ...on, cli: "codex" })).toBe(false);
        expect(offersFastMode({ ...on, cli: "opencode", surface: "chat" })).toBe(false);
        expect(offersFastMode({ ...on, place: "computer" })).toBe(false);
    });
});
