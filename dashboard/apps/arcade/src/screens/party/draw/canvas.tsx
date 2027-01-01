"use client";

/** The drawing, and for whoever draws it, the pen. */

import { paint } from "./paint";
import { useArcadeT } from "../../i18n";
import { useEffect, useRef } from "react";
import type { InkChange, InkOp } from "../../../lib/party/draw/ink";
import { CANVAS_HEIGHT, CANVAS_WIDTH } from "../../../lib/party/draw/ink";

export interface Pen {
    readonly color: number;
    readonly size: number;
    readonly fill: boolean;
}

/** A point is kept once the pen has moved this far, in grid units. */
const STEP = 4;

export function DrawingCanvas({
    ops,
    pen,
    onInk
}: {
    ops: readonly InkOp[];
    pen: Pen;
    /** Absent for those who only watch. */
    onInk?: (change: InkChange) => void;
}) {
    const t = useArcadeT();
    const canvas = useRef<HTMLCanvasElement>(null);
    const drawn = useRef<readonly InkOp[]>([]);
    const stroke = useRef<{ id: number; pointer: number; x: number; y: number } | null>(null);

    useEffect(() => {
        const context = canvas.current?.getContext("2d", { willReadFrequently: true });
        if (!context) return;
        paint(context, drawn.current, ops);
        drawn.current = ops;
    }, [ops]);

    const at = (event: { clientX: number; clientY: number }) => {
        const box = canvas.current!.getBoundingClientRect();
        const within = (value: number, size: number, grid: number) =>
            size ? Math.min(grid, Math.max(0, Math.round((value / size) * grid))) : grid / 2;
        return {
            x: within(event.clientX - box.left, box.width, CANVAS_WIDTH),
            y: within(event.clientY - box.top, box.height, CANVAS_HEIGHT)
        };
    };
    const send = (id: number, x: number, y: number) =>
        onInk?.({ do: "line", id, color: pen.color, size: pen.size, points: [x, y] });

    return (
        <canvas
            ref={canvas}
            width={CANVAS_WIDTH}
            height={CANVAS_HEIGHT}
            role="img"
            aria-label={t("party.drawing.canvas")}
            data-target="canvas"
            className={`block aspect-[4/3] w-full rounded-xl border-4 border-border bg-white shadow-lg ${
                onInk ? "cursor-crosshair touch-none" : ""
            }`}
            onClick={(event) => {
                if (pen.fill) onInk?.({ do: "fill", color: pen.color, ...at(event) });
            }}
            onPointerDown={(event) => {
                if (!onInk || pen.fill || event.button) return;
                event.currentTarget.setPointerCapture?.(event.pointerId);
                const point = at(event);
                const id = Math.floor(Math.random() * 1_000_000);
                stroke.current = { id, pointer: event.pointerId, ...point };
                send(id, point.x, point.y);
            }}
            onPointerMove={(event) => {
                const current = stroke.current;
                if (!current || current.pointer !== event.pointerId) return;
                const { x, y } = at(event);
                if (Math.hypot(x - current.x, y - current.y) < STEP) return;
                stroke.current = { ...current, x, y };
                send(current.id, x, y);
            }}
            onPointerUp={() => (stroke.current = null)}
            onPointerCancel={() => (stroke.current = null)}
        />
    );
}
