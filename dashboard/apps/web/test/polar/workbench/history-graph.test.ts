import { describe, expect, it } from "vitest";
import * as graph from "@/lib/polar/workbench/history-graph";

const commit = (hash: string, ...parents: string[]): graph.Commit => ({
    hash,
    parents,
    author: "Example",
    at: 0,
    refs: [],
    subject: hash
});

describe("the history graph", () => {
    it("reads git's lines and drops one cut short", () => {
        const line = ["a1", "b1 c1", "Example", "10", "HEAD -> main, origin/HEAD", "merge  "];
        expect(graph.parseHistory(`${line.join("\u001f")}\nb1\u001f`)).toEqual([
            {
                hash: "a1",
                parents: ["b1", "c1"],
                author: "Example",
                at: 10,
                refs: ["main"],
                subject: "merge"
            }
        ]);
    });

    it("gives a merged branch its own lane and closes it at the fork", () => {
        const rows = graph.graphRows([
            commit("m", "a", "s"),
            commit("s", "base"),
            commit("a", "base"),
            commit("base")
        ]);
        expect(rows.map((row) => row.lane)).toEqual([0, 1, 0, 1]);
        expect(rows[0]!.out).toEqual([0, 1]);
        expect(rows[1]!.through).toEqual([0]);
        expect(rows[2]!.out).toEqual([1]);
        expect(rows[3]).toEqual({ lane: 1, through: [], into: [1], out: [] });
    });
});
