import { describe, expect, it } from "vitest";
import { withContext } from "@/lib/polar/code-context-copy";

describe("copying code with its place", () => {
    it("names the file and the lines", () => {
        expect(withContext("src/a.ts", { from: 2, to: 3, text: "one\ntwo\n" })).toBe(
            "src/a.ts:2-3\n```\none\ntwo\n```\n"
        );
        expect(withContext("a.ts", { from: 4, to: 4, text: "x" })).toBe("a.ts:4\n```\nx\n```\n");
    });

    it("fences longer than any run of backticks inside", () => {
        expect(withContext("a.md", { from: 1, to: 1, text: "```js" })).toBe("a.md:1\n````\n```js\n````\n");
    });
});
