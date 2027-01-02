import { describe, expect, it } from "vitest";
import { patchRows } from "@/lib/agents/pr-patch";

describe("a pull request's patch", () => {
    it("numbers each line on the side a comment would name", () => {
        const rows = patchRows("@@ -10,2 +20,2 @@ fn\n same\n-old\n+new\n\\ No newline at end of file");
        expect(rows.map((row) => [row.kind, row.line, row.side])).toEqual([
            ["hunk", null, "RIGHT"],
            ["same", 20, "RIGHT"],
            ["del", 11, "LEFT"],
            ["add", 21, "RIGHT"]
        ]);
    });
});
