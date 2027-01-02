import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/polar/one-shot", () => ({}));
vi.mock("@/lib/polar/access", () => ({}));
vi.mock("@/lib/rate-limit-service", () => ({}));
vi.mock("@/lib/agents/session-checkout", () => ({}));

import { cleanMessage, pullText } from "@/lib/polar/commit-message";

describe("a pull request's words, as a model answers them", () => {
    it("takes the first line as the title and the rest as the description", () => {
        expect(pullText("Add a faster tier\n\nWhat changes.\n\n- one\n- two")).toEqual({
            title: "Add a faster tier",
            body: "What changes.\n\n- one\n- two"
        });
    });

    it("drops the marks a model puts around a title", () => {
        for (const line of ["# Fix it", "Title: Fix it", "**Fix it**"])
            expect(pullText(line)).toEqual({ title: "Fix it", body: "" });
        expect(pullText(cleanMessage("```markdown\nFix it\n\nWhy.\n```"))).toEqual({
            title: "Fix it",
            body: "Why."
        });
    });
});
