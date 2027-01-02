import { describe, expect, it } from "vitest";
import { layoutGraph } from "@/lib/runners/graph-layout";
import { parseWorkflowJobs, runGraph } from "@/lib/runners/workflow-graph";

const edges = (graph: ReturnType<typeof runGraph>) => graph.edges.map((edge) => `${edge.from}>${edge.to}`).sort();
const jobs = (...names: string[]) => names.map((name, index) => ({ id: index + 1, name }));

describe("the edges of a run", () => {
    it("follow needs, by name or id", () => {
        const defs = parseWorkflowJobs(`
jobs:
  build:
    name: Build it
    runs-on: x
  test:
    needs: build
    runs-on: x
  ship:
    needs: [build, test]
    runs-on: x
`);
        expect(edges(runGraph(defs, jobs("Build it", "test", "ship")))).toEqual(["build>ship", "build>test", "test>ship"]);
    });

    it("keep a matrix on one node, suffixed or templated", () => {
        const defs = parseWorkflowJobs(`
jobs:
  test:
    strategy: { matrix: { node: [20, 22] } }
  pack:
    name: Pack for \${{ matrix.os }}
    needs: test
    strategy: { matrix: { os: [a, b] } }
`);
        const graph = runGraph(defs, jobs("test (20)", "test (22)", "Pack for a", "Pack for b"));
        expect(graph.nodes.map((node) => [node.key, node.jobIds])).toEqual([
            ["test", [1, 2]],
            ["pack", [3, 4]]
        ]);
        expect(edges(graph)).toEqual(["test>pack"]);
    });

    it("go into a reusable workflow that could be read", () => {
        const top = parseWorkflowJobs(`
jobs:
  lint: {}
  call:
    needs: lint
    uses: ./.github/workflows/inner.yml
  done:
    needs: call
`);
        const inner = parseWorkflowJobs("jobs:\n  a: {}\n  b:\n    needs: a\n");
        const called = new Map([["./.github/workflows/inner.yml", inner]]);
        expect(edges(runGraph(top, jobs("lint", "call / a", "call / b", "done"), called))).toEqual([
            "call/a>call/b",
            "call/b>done",
            "lint>call/a"
        ]);
        // Unread, the called workflow is one node under its caller.
        expect(edges(runGraph(top, jobs("lint", "call / a", "call / b", "done")))).toEqual(["call>done", "lint>call"]);
    });

    it("draw a job that cannot be matched with no edge", () => {
        const defs = parseWorkflowJobs(`
jobs:
  one: { name: "\${{ matrix.x }}", strategy: { matrix: { x: [1] } } }
  same: { name: Twin }
  other: { name: Twin, needs: same }
`);
        const graph = runGraph(defs, jobs("1", "Twin"));
        expect(graph.nodes.map((node) => node.key)).toEqual(["?1", "?2"]);
        expect(graph.edges).toEqual([]);
    });

    it("reads nothing from a file that is not a workflow", () => {
        expect(parseWorkflowJobs(": not yaml [")).toEqual([]);
        expect(parseWorkflowJobs("name: only")).toEqual([]);
    });

    it("lays hundreds of jobs and a cycle out", () => {
        const many = jobs(...Array.from({ length: 300 }, (_, index) => `test (${index})`));
        const defs = parseWorkflowJobs("jobs:\n  test:\n    strategy: { matrix: { n: [1] } }\n");
        expect(layoutGraph(runGraph(defs, many))).toHaveLength(1);
        const loop = parseWorkflowJobs("jobs:\n  a: { needs: b }\n  b: { needs: a }\n");
        expect(layoutGraph(runGraph(loop, jobs("a", "b")))).toHaveLength(2);
    });
});
