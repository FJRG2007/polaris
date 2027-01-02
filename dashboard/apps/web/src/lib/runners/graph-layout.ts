/** Where each node of a job graph is drawn. On its own so the screen that draws
 *  it does not carry the workflow parser. */

import type { GraphNode, WorkflowGraph } from "./workflow-graph";

export const NODE = { width: 240, head: 40, row: 28, gapX: 64, gapY: 16, rows: 6 } as const;

export interface PlacedNode extends GraphNode {
    readonly x: number;
    readonly y: number;
    readonly height: number;
}

/** Columns by the longest chain of needs behind a node, top to bottom within one. */
export function layoutGraph(graph: WorkflowGraph): PlacedNode[] {
    const before = new Map<string, string[]>();
    for (const edge of graph.edges) before.set(edge.to, [...(before.get(edge.to) ?? []), edge.from]);
    const layers = new Map<string, number>();
    const layerOf = (key: string, seen: Set<string>): number => {
        const held = layers.get(key);
        if (held !== undefined) return held;
        // A file with a cycle never runs; it still has to draw.
        if (seen.has(key)) return 0;
        seen.add(key);
        const layer = Math.max(0, ...(before.get(key) ?? []).map((from) => layerOf(from, seen) + 1));
        layers.set(key, layer);
        return layer;
    };
    const heights = new Map<number, number>();
    return graph.nodes.map((node) => {
        const layer = layerOf(node.key, new Set());
        const count = node.jobIds.length;
        const rows = count > 1 ? Math.min(count, NODE.rows) + (count > NODE.rows ? 1 : 0) : 0;
        const height = NODE.head + rows * NODE.row;
        const y = heights.get(layer) ?? 0;
        heights.set(layer, y + height + NODE.gapY);
        return { ...node, x: layer * (NODE.width + NODE.gapX), y, height };
    });
}
