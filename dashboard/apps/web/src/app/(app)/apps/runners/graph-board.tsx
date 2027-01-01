"use client";

/**
 * A run's or a workflow's jobs on a canvas: columns by what each one needs,
 * lines between them. Read only, so it takes the getting around from the
 * automation canvas (`useBoardGestures`, `zoomViewAt`, `fitBoard`) and none of
 * its editing, and draws with no graph library.
 */

import { Maximize, ZoomIn, ZoomOut } from "lucide-react";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { Button, fitBoard, useBoardGestures, zoomViewAt, type BoardView } from "@polaris/ui";
import { useCallback, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { WorkflowGraph } from "@/lib/runners/workflow-graph";
import { layoutGraph, NODE, type PlacedNode } from "@/lib/runners/graph-layout";

const LIMITS = { min: 0.2, max: 2 };
const FIT = { padding: 0.06, minZoom: 0.4, maxZoom: 1 };
const STEP = 1.2;

export function GraphBoard({
    graph,
    renderNode
}: {
    graph: WorkflowGraph;
    renderNode: (node: PlacedNode) => ReactNode;
}) {
    const t = useTranslations("runners");
    const frame = useRef<HTMLDivElement>(null);
    const [view, setView] = useState<BoardView>({ x: 0, y: 0, zoom: 1 });
    const nodes = useMemo(() => layoutGraph(graph), [graph]);
    const byKey = useMemo(() => new Map(nodes.map((node) => [node.key, node])), [nodes]);
    const width = Math.max(0, ...nodes.map((node) => node.x + NODE.width));
    const height = Math.max(0, ...nodes.map((node) => node.y + node.height));

    const fit = useCallback(() => {
        const rect = frame.current?.getBoundingClientRect();
        if (rect) setView(fitBoard({ x: 0, y: 0, width, height }, rect, FIT));
    }, [width, height]);
    // Fitted when the shape changes, not on every poll: a reader's own zoom stays.
    useLayoutEffect(fit, [fit]);

    const zoom = (factor: number) => {
        const rect = frame.current?.getBoundingClientRect();
        if (rect) setView((now) => zoomViewAt(now, factor, { x: rect.width / 2, y: rect.height / 2 }, LIMITS));
    };

    useBoardGestures(frame, {
        onZoom: (factor, at) => setView((now) => zoomViewAt(now, factor, at, LIMITS)),
        onPan: (dx, dy) => setView((now) => ({ ...now, x: now.x + dx, y: now.y + dy })),
        grabs: (target) => !target.closest("button, a")
    });

    /** A node reached by keyboard outside the frame is brought into it. */
    const reveal = (node: PlacedNode) => {
        const rect = frame.current?.getBoundingClientRect();
        if (!rect) return;
        setView((now) => {
            const left = node.x * now.zoom + now.x;
            const top = node.y * now.zoom + now.y;
            const inside = left >= 0 && top >= 0 && left < rect.width - 40 && top < rect.height - 40;
            return inside ? now : { ...now, x: 16 - node.x * now.zoom, y: 16 - node.y * now.zoom };
        });
    };

    return (
        <div className="relative">
            <div
                ref={frame}
                className="h-[28rem] touch-none select-none overflow-hidden rounded-lg border border-border bg-muted/20"
            >
                <div
                    className="relative origin-top-left"
                    style={{ width, height, transform: `translate(${view.x}px, ${view.y}px) scale(${view.zoom})` }}
                >
                    <svg aria-hidden className="absolute inset-0 overflow-visible text-border" width={width} height={height}>
                        {graph.edges.map((edge) => {
                            const from = byKey.get(edge.from);
                            const to = byKey.get(edge.to);
                            if (!from || !to) return null;
                            const x1 = from.x + NODE.width;
                            const y1 = from.y + NODE.head / 2;
                            const y2 = to.y + NODE.head / 2;
                            const bend = NODE.gapX / 2;
                            return (
                                <path
                                    key={`${edge.from}>${edge.to}`}
                                    data-edge={`${edge.from}>${edge.to}`}
                                    d={`M ${x1} ${y1} C ${x1 + bend} ${y1}, ${to.x - bend} ${y2}, ${to.x} ${y2}`}
                                    fill="none"
                                    stroke="currentColor"
                                    strokeWidth={2}
                                />
                            );
                        })}
                    </svg>
                    {nodes.map((node) => (
                        <div
                            key={node.key}
                            onFocus={() => reveal(node)}
                            className="absolute flex flex-col overflow-hidden rounded-md border border-border bg-background"
                            style={{ left: node.x, top: node.y, width: NODE.width, height: node.height }}
                        >
                            {renderNode(node)}
                        </div>
                    ))}
                </div>
            </div>
            <div className="absolute bottom-2 end-2 flex gap-1 rounded-md border border-border bg-background p-1">
                <Button size="icon" variant="ghost" aria-label={t("view.run.zoomOut")} title={t("view.run.zoomOut")} onClick={() => zoom(1 / STEP)}>
                    <ZoomOut className="size-4" />
                </Button>
                <Button size="icon" variant="ghost" aria-label={t("view.run.zoomIn")} title={t("view.run.zoomIn")} onClick={() => zoom(STEP)}>
                    <ZoomIn className="size-4" />
                </Button>
                <Button size="icon" variant="ghost" aria-label={t("view.run.fit")} title={t("view.run.fit")} onClick={fit}>
                    <Maximize className="size-4" />
                </Button>
            </div>
        </div>
    );
}
