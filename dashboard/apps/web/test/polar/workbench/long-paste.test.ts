import { describe, expect, it } from "vitest";
import { LONG_PASTE, pasteBecomesFile } from "@/lib/polar/long-paste";

describe("a long paste", () => {
    it("stays as words while it fits", () => {
        expect(pasteBecomesFile("hello", 0, 20_000)).toBe(false);
        expect(pasteBecomesFile("x".repeat(100), 19_900, 20_000)).toBe(false);
    });

    it("becomes a file when the box would cut it, or when it is very long", () => {
        expect(pasteBecomesFile("x".repeat(101), 19_900, 20_000)).toBe(true);
        expect(pasteBecomesFile("x".repeat(LONG_PASTE), 0, 1_000_000)).toBe(true);
    });
});
