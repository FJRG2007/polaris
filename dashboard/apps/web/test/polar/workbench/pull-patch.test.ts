import { describe, expect, it } from "vitest";
import { patchRows, splitDiff } from "@/lib/polar/issues/patch";

describe("a pull request's patch", () => {
    it("numbers each line as it was and as it is", () => {
        expect(patchRows("@@ -3,2 +3,3 @@ fn\\n a\\n-b\\n+c\\n+d\\n").map((r) => [r.kind, r.old, r.new])).toEqual([
            ["hunk", null, null],
            ["same", 3, 3],
            ["del", 4, null],
            ["add", null, 4],
            ["add", null, 5]
        ]);
        expect(patchRows("")).toEqual([]);
    });

    it("cuts a whole diff into its files, moved and binary ones too", () => {
        const diff = [
            "diff --git a/a.ts b/a.ts",
            "--- a/a.ts",
            "+++ b/a.ts",
            "@@ -1 +1 @@",
            "-x",
            "+y",
            "diff --git a/old.png b/new.png",
            "rename from old.png",
            "rename to new.png",
            ""
        ].join("\\n");
        expect(splitDiff(diff)).toEqual([
            { path: "a.ts", oldPath: "a.ts", patch: "@@ -1 +1 @@\\n-x\\n+y\\n" },
            { path: "new.png", oldPath: "old.png", patch: "" }
        ]);
    });
});
