import { describe, expect, it } from "vitest";
import { linkRefs } from "@/lib/polar/ref-links";

const repo = "acme/app";
const link = "[#12](https://github.com/acme/app/issues/12)";

describe("linkRefs", () => {
    it("links a number written on its own", () => {
        expect(linkRefs("Fixes #12.", repo)).toBe(`Fixes ${link}.`);
        expect(linkRefs("(#12, #12)", repo)).toBe(`(${link}, ${link})`);
    });

    it("leaves code, links, addresses and look-alikes alone", () => {
        for (const text of ["`#12`", "```\n#12\n```", "[see #12](https://example.com)", "https://example.com/a#12", "#012", "abc#12", "# 12"])
            expect(linkRefs(text, repo)).toBe(text);
    });

    it("does nothing without a repository", () => {
        expect(linkRefs("#12", null)).toBe("#12");
        expect(linkRefs("#12", "not a repo")).toBe("#12");
    });
});
