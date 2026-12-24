import * as core from "../src/index";
import { describe, expect, it } from "vitest";

const snippet = (name: string, keyword: string | null, text = "Hello"): core.LauncherSnippet => ({
    id: name,
    name,
    text,
    keyword,
    orgId: null,
    orgName: null,
    editable: true
});

describe("launcher snippets", () => {
    it("takes keywords without spaces, quotes or backticks", () => {
        expect(core.snippetKeywordSchema.safeParse(";sig").success).toBe(true);
        expect(core.snippetKeywordSchema.safeParse("!addr-2").success).toBe(true);
        expect(core.snippetKeywordSchema.safeParse("my sig").success).toBe(false);
        expect(core.snippetKeywordSchema.safeParse("`x").success).toBe(false);
        expect(core.snippetKeywordSchema.safeParse("“x").success).toBe(false);
        expect(core.snippetInputSchema.safeParse({ name: "Blank", text: "   " }).success).toBe(false);
    });

    it("finds the keyword first, then names, then text for three letters or more", () => {
        const all = [snippet("Signature", ";sig", "Best, Ana"), snippet("Sig line", null), snippet("Address", "addr", "1 Main St")];
        expect(core.matchSnippets(all, ";sig").map((one) => one.name)).toEqual(["Signature"]);
        expect(core.matchSnippets(all, "sig").map((one) => one.name)).toEqual(["Signature", "Sig line"]);
        expect(core.matchSnippets(all, "main").map((one) => one.name)).toEqual(["Address"]);
        expect(core.matchSnippets(all, "ma")).toEqual([]);
    });

    it("expands placeholders and marks the cursor", () => {
        const now = new Date(2026, 0, 5, 8, 0, 0);
        expect(core.expandSnippet("Hi {argument name=\"who\"},{cursor} {clipboard | uppercase}", { now, arguments: { who: "Ana" }, clipboard: ["x"] })).toEqual({
            text: "Hi Ana, X",
            cursor: 7
        });
    });

    it("reads Raycast's file, dropping a keyword that cannot be one, and writes one back", () => {
        const read = core.readSnippetFile([{ name: "A", text: "a", keyword: "a b" }, { name: "B", text: "b", keyword: ";b" }, { name: "", text: "x" }, 7]);
        expect(read?.rejected).toBe(2);
        expect(read?.entries.map((entry) => [entry.name, entry.keyword])).toEqual([
            ["A", null],
            ["B", ";b"]
        ]);
        expect(core.snippetFile([snippet("A", null, "a"), snippet("B", ";b", "b")])).toEqual([
            { name: "A", text: "a" },
            { name: "B", text: "b", keyword: ";b" }
        ]);
        expect(core.readSnippetFile("nope")).toBeNull();
    });
});
