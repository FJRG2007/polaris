import { describe, expect, it } from "vitest";
import { QUOTE_MAX, withQuote } from "@/lib/polar/quote";

describe("quoting a selection", () => {
    it("quotes every line under what is typed", () => {
        expect(withQuote("", " a\nb ")).toBe("> a\n> b\n\n");
        expect(withQuote("see ", "a")).toBe("see\n\n> a\n\n");
        expect(withQuote("see", "   ")).toBe("see");
    });

    it("keeps a quote bounded", () => {
        expect(withQuote("", "x".repeat(QUOTE_MAX + 10))).toHaveLength(QUOTE_MAX + 4);
    });
});
