/**
 * A Code session's edit reaches the thread as the change it made: Claude
 * Code records the diff beside its answer (`toolUseResult.structuredPatch`),
 * the decoder stores that as the step's result, and the display reads it as
 * a diff. Any other result keeps its own text.
 */

import { describe, expect, it } from "vitest";
import { claudePatchText, decodeClaudeLine } from "@/lib/agents/transcript-decoders";
import { actionFromCode } from "@/lib/polar/action-display";
import { looksLikePatch, parsePatch } from "@/lib/polar/action-diff";

const result = (toolUseResult: unknown, isError = false) =>
    JSON.stringify({
        type: "user",
        uuid: "u-1",
        toolUseResult,
        message: {
            role: "user",
            content: [
                {
                    type: "tool_result",
                    tool_use_id: "toolu_1",
                    is_error: isError,
                    content: "The file src/a.ts has been updated."
                }
            ]
        }
    });

describe("an edit's stored result", () => {
    const patch = {
        filePath: "src/a.ts",
        structuredPatch: [{ oldStart: 3, oldLines: 3, newStart: 3, newLines: 3, lines: [" keep", "-old", "+new", " keep"] }]
    };

    it("is the diff Claude Code recorded", () => {
        const [row] = decodeClaudeLine(result(patch));
        expect(row!.body.startsWith("--- a/src/a.ts\n+++ b/src/a.ts\n@@ -3,3 +3,3 @@")).toBe(true);
        expect(looksLikePatch(row!.body)).toBe(true);
    });

    it("draws as the change it made", () => {
        const [row] = decodeClaudeLine(result(patch));
        const step = actionFromCode({ name: "Edit", kind: "edit", input: "src/a.ts", output: row!.body, state: "done", ms: 5 }, "s", null);
        const diff = parsePatch(step.output);
        expect(diff.added).toBe(1);
        expect(diff.removed).toBe(1);
        expect(diff.lines.find((line) => line.kind === "add")).toMatchObject({ text: "new", newNo: 4 });
    });

    it("draws a created file as every line added", () => {
        const text = claudePatchText({ type: "create", filePath: "b.ts", content: "a\nb\n" });
        expect(text).toBe("--- /dev/null\n+++ b/b.ts\n@@ -0,0 +1,2 @@\n+a\n+b");
    });

    it("keeps any other result's own text, and a failed edit's error", () => {
        expect(decodeClaudeLine(result({ stdout: "hi" }))[0]!.body).toBe("The file src/a.ts has been updated.");
        expect(decodeClaudeLine(result(patch, true))[0]!.body).toBe("The file src/a.ts has been updated.");
        expect(claudePatchText({ structuredPatch: [{ oldStart: "x" }] })).toBeNull();
        expect(claudePatchText(null)).toBeNull();
    });
});
