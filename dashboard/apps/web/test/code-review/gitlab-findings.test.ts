/** Where a GitLab comment may sit, and what a model's answer is read as. */

import { describe, expect, it } from "vitest";
import * as findings from "@/lib/code-review/gitlab-findings";

const changes = [
    {
        path: "new.js",
        oldPath: "old.js",
        status: "renamed" as const,
        diff: "@@ -1,3 +1,3 @@\n keep\n-gone\n+here\n keep",
        additions: 1,
        deletions: 1
    }
];
const refs = { baseSha: "b", startSha: "s", headSha: "h" };
const at = (line: number, side: "LEFT" | "RIGHT") =>
    findings.positionFor(changes, refs, { path: "new.js", line, side });

describe("a diff position", () => {
    it("names an added line by new_line, a removed one by old_line, a kept one by both", () => {
        expect(at(2, "RIGHT")).toMatchObject({ new_line: 2, old_path: "old.js" });
        expect(at(2, "RIGHT")).not.toHaveProperty("old_line");
        expect(at(2, "LEFT")).toMatchObject({ old_line: 2 });
        expect(at(2, "LEFT")).not.toHaveProperty("new_line");
        expect(at(3, "RIGHT")).toMatchObject({ old_line: 3, new_line: 3 });
        expect(at(9, "RIGHT")).toBeNull();
    });
});

describe("a model's review", () => {
    it("leaves out only the finding that does not read", () => {
        const read = findings.parseModelReview(
            'Sure: {"summary":"s","findings":[{"path":"a","line":1,"title":"t"},{"line":"x"}]}'
        );
        expect(read?.findings).toHaveLength(1);
        expect(findings.parseModelReview("no json")).toBeNull();
    });

    it("cannot start a quick action or mention anybody", () => {
        const text = findings.safeMarkdown("/merge\nask @admin <!-- x -->");
        expect(text).not.toMatch(/^\/merge/m);
        expect(text).not.toContain("@admin");
        expect(text).not.toContain("<!--");
    });
});
