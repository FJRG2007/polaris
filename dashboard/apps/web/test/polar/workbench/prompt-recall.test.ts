import { describe, expect, it } from "vitest";
import { recallPrompt } from "@/lib/polar/prompt-recall";

describe("recalling what was sent", () => {
    const sent = ["first", "second"];

    it("walks back from an empty box and stops at the oldest", () => {
        expect(recallPrompt(sent, "", null, "older")).toEqual({ at: 1, value: "second" });
        expect(recallPrompt(sent, "second", 1, "older")).toEqual({ at: 0, value: "first" });
        expect(recallPrompt(sent, "first", 0, "older")).toBeNull();
    });

    it("walks forward and empties past the newest", () => {
        expect(recallPrompt(sent, "first", 0, "newer")).toEqual({ at: 1, value: "second" });
        expect(recallPrompt(sent, "second", 1, "newer")).toEqual({ at: null, value: "" });
    });

    it("leaves typed words alone, an edited recall included", () => {
        expect(recallPrompt(sent, "draft", null, "older")).toBeNull();
        expect(recallPrompt(sent, "second, edited", 1, "newer")).toBeNull();
        expect(recallPrompt([], "", null, "older")).toBeNull();
    });
});
