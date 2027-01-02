import { describe, expect, it } from "vitest";
import { fencedRuns } from "@/lib/polar/fenced-runs";
import { withoutEchoes } from "@/lib/polar/code-history";

describe("a message with fenced code", () => {
    it("is cut into its words and its code", () => {
        expect(fencedRuns("tour.txt:1\n```\nfirst line\n```\n\nwhat is this?")).toEqual([
            { code: false, text: "tour.txt:1" },
            { code: true, text: "first line", language: null },
            { code: false, text: "what is this?" }
        ]);
    });

    it("keeps the language, the indentation and the blank lines of the code", () => {
        expect(fencedRuns("```ts\n    const a = 1;\n\n    a;\n```")).toEqual([
            { code: true, text: "    const a = 1;\n\n    a;", language: "ts" }
        ]);
    });

    it("leaves words with no whole fence as they were", () => {
        for (const text of ["  two spaces\n\nand a gap\n", "an open\n```\nfence", "use ```this``` here", ""])
            expect(fencedRuns(text)).toEqual([{ code: false, text }]);
    });

    it("is not closed by a shorter fence inside it", () => {
        expect(fencedRuns("````md\n```\nx\n```\n````")).toEqual([
            { code: true, text: "```\nx\n```", language: "md" }
        ]);
    });
});

describe("the line that says something was asked", () => {
    const prompt = (detail: string, subject = "") => ({ kind: "prompt", detail, subject });

    it("is left out where the message itself is there to read", () => {
        const said = ["fix  the\nlogin page please"];
        expect(withoutEchoes([prompt(""), prompt("fix the login..."), prompt("fix the login page please")], said)).toEqual([]);
    });

    it("stays when it says more: another account, or a message that was not kept", () => {
        const kept = [prompt("fix it", "Work"), prompt("something else"), { kind: "turn.end", detail: "", subject: "" }];
        expect(withoutEchoes(kept, ["fix it"])).toEqual(kept);
    });
});
