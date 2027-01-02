import { describe, expect, it } from "vitest";
import { offersFastMode } from "@/lib/polar/fast-mode";

const on = { cli: "claude", place: "local", provider: "anthropic", model: "claude-opus-5-5" };

describe("which session may be switched to fast mode", () => {
    it("offers it for the models Anthropic documents it for", () => {
        expect(offersFastMode(on)).toBe(true);
        expect(offersFastMode({ ...on, model: "claude-fable-5-2[1m]" })).toBe(true);
        expect(offersFastMode({ ...on, model: "claude-opus-5-20270101" })).toBe(true);
    });

    it("keeps it away from anything else", () => {
        expect(offersFastMode({ ...on, model: "claude-opus-5-6" })).toBe(false);
        expect(offersFastMode({ ...on, model: null })).toBe(false);
        expect(offersFastMode({ ...on, provider: "openrouter" })).toBe(false);
        expect(offersFastMode({ ...on, cli: "codex" })).toBe(false);
        expect(offersFastMode({ ...on, place: "computer" })).toBe(false);
    });
});
