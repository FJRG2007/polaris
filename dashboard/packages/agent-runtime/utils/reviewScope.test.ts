import { describe, expect, it } from "vitest";
import { historyContinues, scopeInstructions } from "./reviewScope.ts";

describe("a re-review", () => {
    it("reads from the last reviewed commit", () => {
        const text = scopeInstructions({ full: false, since: "a".repeat(40) });
        expect(text).toContain("IncrementalReview");
        expect(text).toContain("aaaaaaa");
    });

    it("reads everything when asked in full or with nothing to start from", () => {
        expect(scopeInstructions({ full: true, since: "a".repeat(40) })).toContain("full review");
        expect(scopeInstructions({ full: false, since: null })).toContain("full review");
    });

    it("does not read a difference across a force push or a rebase", () => {
        expect(historyContinues("ahead")).toBe(true);
        expect(historyContinues("diverged")).toBe(false);
        expect(historyContinues("behind")).toBe(false);
    });
});
