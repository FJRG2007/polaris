import { describe, expect, it } from "vitest";
import { framedPage } from "@/lib/polar/framed-pages";

describe("framedPage", () => {
    it("frames the pages beside the workbench and names their rail entry", () => {
        expect(framedPage("/polar/board")).toBe("/polar/board");
        expect(framedPage("/polar/code-review/repositories/1")).toBe("/polar/code-review");
        expect(framedPage("/polar/reviews/abc")).toBe("/polar/reviews");
    });

    it("leaves the workbench, the settings and shared transcripts alone", () => {
        for (const path of ["/polar", "/polar/settings/usage", "/polar/shared/x", "/chat", null])
            expect(framedPage(path)).toBeNull();
    });
});
