import { describe, expect, it } from "vitest";
import { chunkText } from "@/lib/polar/knowledge/chunk";
import { singleRead } from "@/lib/polar/knowledge/read";
import { citeSources, sourcesOf } from "@/lib/polar/web-sources";
import { bitString, cosine, fuse, packVector, signBytes, tsQueryOf, unpackVector } from "@/lib/polar/knowledge/rank";

describe("chunking", () => {
    it("keeps each passage under its headings", () => {
        const passages = chunkText("# Handbook\n\nIntro.\n\n## Leave\n\nTwenty days.");
        expect(passages).toEqual([
            { heading: "Handbook", text: "Intro." },
            { heading: "Handbook / Leave", text: "Twenty days." }
        ]);
    });

    it("cuts long text to size and repeats the end of one at the start of the next", () => {
        const text = Array.from({ length: 900 }, (_, index) => `word${index}.`).join(" ");
        const passages = chunkText(text, 1000, 100);
        expect(passages.length).toBeGreaterThan(5);
        expect(passages.every((passage) => passage.text.length <= 1000)).toBe(true);
        const last = passages[0]!.text.split(" ").at(-1)!;
        expect(passages[1]!.text).toContain(last);
        expect(passages.at(-1)!.text).toContain("word899.");
    });

    it("gives nothing for nothing", () => {
        expect(chunkText("  \n\n ")).toEqual([]);
    });
});

describe("ranking", () => {
    const row = (id: string, sourceId = id) => ({ id, sourceId });

    it("puts what both rankings found first", () => {
        const merged = fuse([[row("a"), row("b")], [row("b"), row("c")]], 3);
        expect(merged.map((hit) => hit.id)).toEqual(["b", "a", "c"]);
    });

    it("takes at most three passages of one source", () => {
        const many = ["1", "2", "3", "4", "5"].map((id) => row(id, "s"));
        expect(fuse([[...many, row("x", "t")]], 10).map((hit) => hit.id)).toEqual(["1", "2", "3", "x"]);
    });

    it("builds a query with no operators of the asker's", () => {
        expect(tsQueryOf("Vacaciones & días!  (202")).toBe("vacaciones | dias | 202:*");
        expect(tsQueryOf("'; | !")).toBe("");
    });

    it("round trips vectors and reads their sign bits", () => {
        expect([...unpackVector(packVector([1, -2, 0.5]))]).toEqual([1, -2, 0.5]);
        expect(bitString(signBytes([1, -1, 1, 0, 0, 0, 0, 1, 1]))).toBe("1010000110000000");
        expect(cosine([1, 0], [1, 0])).toBe(1);
        expect(cosine([1, 0], [0, 1])).toBe(0);
    });
});

describe("sources", () => {
    it("allows one reading statement only", () => {
        expect(singleRead("SELECT * FROM a;")).toBe(true);
        expect(singleRead("with x as (select 1) select * from x")).toBe(true);
        expect(singleRead("select 1; drop table a")).toBe(false);
        expect(singleRead("delete from a")).toBe(false);
    });

    it("shows a passage as a numbered source, like a web page", () => {
        const url = "/polar/settings/knowledge/k?passage=c";
        const output = { data: { results: [{ url, title: "HR > Leave" }] } };
        const sources = sourcesOf([{ type: "tool-knowledge_search", state: "output-available", output }]);
        expect(sources).toEqual([{ url, title: "HR > Leave", host: "Polaris" }]);
        expect(citeSources(`Twenty days [HR](${url}).`, sources)).toBe(`Twenty days [\\[1\\]](${url}).`);
    });
});
