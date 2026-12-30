import * as core from "@polaris/core";
import { describe, expect, it } from "vitest";
import * as simple from "@polaris-app/places/src/lib/simple-automation";

/** A scene with two buttons: each runs its own steps side by side (fixture data). */
const press = (id: string, alias: string) => ({
    id,
    type: "core.manual",
    typeVersion: 1,
    alias,
    config: {}
});
const step = (id: string, config: Record<string, unknown>) => ({
    id,
    type: "home.action.device",
    typeVersion: 1,
    config: { kind: "device", placeId: "place-1", deviceId: `device-${id}`, ...config }
});
const wire = (from: string, to: string, port = "next") => ({
    from: { node: from, port },
    to: { node: to }
});

const OFF = ["off1", "off2", "off3", "dim1", "dim2", "screenOff"];
const ON = ["on1", "on2", "lit1", "lit2", "screenOn"];
const scene = core.automationGraphSchema.parse({
    timeZone: "Europe/Madrid",
    nodes: [
        press("start", "Start the film"),
        press("stop", "End the film"),
        ...["off1", "off2", "off3"].map((id) => step(id, { do: "turn-off" })),
        ...["dim1", "dim2"].map((id) => step(id, { do: "backlight-off" })),
        ...["on1", "on2"].map((id) => step(id, { do: "turn-on" })),
        ...["lit1", "lit2"].map((id) => step(id, { do: "backlight-on" })),
        step("screenOff", { do: "set-option", option: "light", on: false }),
        step("screenOn", { do: "set-option", option: "light", on: true })
    ],
    edges: [...OFF.map((id) => wire("start", id)), ...ON.map((id) => wire("stop", id))]
});

const wires = (graph: core.AutomationGraph) =>
    graph.edges.map((edge) => `${edge.from.node}:${edge.from.port}>${edge.to.node}`).sort();

/** The same nodes, wires and Finally, whatever order they are written in. */
function expectSame(left: core.AutomationGraph, right: core.AutomationGraph): void {
    const byId = (graph: core.AutomationGraph) =>
        [...graph.nodes].sort((a, b) => a.id.localeCompare(b.id));
    expect(byId(left)).toEqual(byId(right));
    expect(wires(left)).toEqual(wires(right));
    expect(left.finally).toEqual(right.finally);
    expect(left.when).toEqual(right.when);
}

function roundTrip(graph: core.AutomationGraph): core.ListFlow {
    const reading = core.readList(graph);
    expect(reading.blocker).toBeNull();
    expectSame(core.graphFromList(reading.flow!), graph);
    return reading.flow!;
}

describe("two buttons with their own steps", () => {
    it("is two blocks in the list, each with its steps side by side", () => {
        const flow = roundTrip(scene);
        const blocks = core.listBlocks(flow);
        expect(blocks.map((block) => block.triggers.map((node) => node.id))).toEqual([
            ["start"],
            ["stop"]
        ]);
        expect(blocks.map((block) => core.isParallelList(block.steps))).toEqual([true, true]);
        expect(core.parallelRows(blocks[0]!.steps).map((row) => row.node.id)).toEqual(OFF);
    });

    it("is two blocks in the simple view, written back unchanged", () => {
        const reading = simple.readBlocks(scene);
        expect(reading.blocker).toBeNull();
        expect(reading.read!.blocks.map((block) => block.steps.length)).toEqual([6, 5]);
        expectSame(simple.writeBlocks(scene, reading.read!), scene);
    });

    it("keeps the other steps when the first of a parallel list goes", () => {
        const flow = core.listFromGraph(scene)!;
        const rows = core.parallelRows(flow.steps).slice(1);
        const next = core.graphFromList({ ...flow, steps: core.parallelList(rows) });
        expect(wires(next)).toEqual(wires(scene).filter((entry) => !entry.endsWith(">off1")));
    });
});

describe("other shapes people build", () => {
    const parse = (nodes: unknown[], edges: unknown[], entry: string | null = null) =>
        core.automationGraphSchema.parse({ nodes, edges, finally: { entry, onCancel: false } });
    const off = (id: string) => step(id, { do: "turn-off" });

    it("draws a Finally chain beside the blocks, in both views", () => {
        const graph = parse(
            [press("t", "Go"), off("a"), off("z"), off("y")],
            [wire("t", "a"), wire("z", "y")],
            "z"
        );
        expect(roundTrip(graph).finally.map((row) => row.node.id)).toEqual(["z", "y"]);
        const read = simple.readBlocks(graph).read!;
        expect(read.finally.map((node) => node.id)).toEqual(["z", "y"]);
        expectSame(simple.writeBlocks(graph, read), graph);
    });

    it("draws a fork in the middle of a chain", () => {
        const graph = parse(
            [press("t", "Go"), off("a"), off("b"), off("c"), off("d")],
            [wire("t", "a"), wire("a", "b"), wire("a", "c"), wire("b", "d")]
        );
        const flow = roundTrip(graph);
        const left = core.removeRow(flow.steps, 1);
        expect(wires(core.graphFromList({ ...flow, steps: left }))).toEqual(
            wires(parse([], [wire("t", "a"), wire("a", "c"), wire("a", "d")]))
        );
    });

    it("draws an app's own condition with its Then", () => {
        const check = { id: "if", type: "home.condition.check", typeVersion: 1, config: {} };
        const graph = parse(
            [press("t", "Go"), check, off("a"), off("b")],
            [wire("t", "if"), wire("if", "a", "then"), wire("if", "b", "then")]
        );
        expect(roundTrip(graph).steps[0]!.then).toHaveLength(1);
    });

    it("keeps steps whose trigger was removed", () => {
        const graph = parse([press("t", "Go"), off("a"), off("b")], [wire("t", "a")]);
        expect(core.listBlocks(roundTrip(graph))).toHaveLength(2);
    });

    it("names the step two paths meet at", () => {
        const graph = parse(
            [press("t", "Go"), press("u", "Stop"), off("a"), off("b"), off("c")],
            [wire("t", "a"), wire("u", "b"), wire("a", "c"), wire("b", "c")]
        );
        expect(core.readList(graph).blocker).toEqual({ node: "c", join: true });
        expect(simple.readBlocks(graph).blocker).toBe("c");
    });
});
