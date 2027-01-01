/** Draws the garden, gliding each ribbon between the cells it was last told. */

import { RIBBON_COLORS } from "./colors";
import { TICK_MS } from "../../lib/live/types";
import type { SnakeFrame } from "../../lib/live/snake/view";

export interface SnakeScene {
    frame: SnakeFrame | null;
    at: number;
}

export const newSnakeScene = (): SnakeScene => ({ frame: null, at: 0 });

export function takeSnakeFrame(scene: SnakeScene, frame: SnakeFrame, now: number): void {
    scene.frame = frame;
    scene.at = now;
}

export function drawSnakes(
    context: CanvasRenderingContext2D,
    scene: SnakeScene,
    width: number,
    height: number,
    now: number,
    still: boolean
): void {
    context.fillStyle = RIBBON_COLORS.ground;
    context.fillRect(0, 0, width, height);
    const frame = scene.frame;
    if (!frame) return;
    const cell = Math.floor(Math.min(width / frame.width, height / frame.height));
    const left = Math.floor((width - cell * frame.width) / 2);
    const top = Math.floor((height - cell * frame.height) / 2);
    context.fillStyle = RIBBON_COLORS.bed;
    context.fillRect(left, top, cell * frame.width, cell * frame.height);
    context.strokeStyle = frame.wrap ? RIBBON_COLORS.open : RIBBON_COLORS.wall;
    context.lineWidth = Math.max(2, cell / 5);
    context.setLineDash(frame.wrap ? [cell / 2, cell / 2] : []);
    context.strokeRect(left, top, cell * frame.width, cell * frame.height);
    context.setLineDash([]);
    const center = (at: number) =>
        [
            left + ((at % frame.width) + 0.5) * cell,
            top + (Math.floor(at / frame.width) + 0.5) * cell
        ] as const;
    const dot = (x: number, y: number, radius: number, fill: string) => {
        context.fillStyle = fill;
        context.beginPath();
        context.arc(x, y, radius, 0, Math.PI * 2);
        context.fill();
    };
    if (frame.food !== null) {
        const pulse = still ? 1 : 1 + Math.sin(now / 180) * 0.12;
        dot(...center(frame.food), cell * 0.32 * pulse, RIBBON_COLORS.seed);
    }
    for (const ribbon of frame.ribbons) {
        if (!ribbon.alive) continue;
        const ahead = frame.phase === "playing" ? (now - scene.at) / (ribbon.move * TICK_MS) : 0;
        const glide = still ? 1 : Math.min(1, ribbon.progress + ahead);
        const color = RIBBON_COLORS.ribbons[ribbon.color]!;
        // Tail first, so the head lies on top
        for (let index = ribbon.body.length - 1; index >= 0; index--) {
            const to = center(ribbon.body[index]!);
            const from = center(ribbon.body[index + 1] ?? ribbon.body[index]!);
            // Across a wrapped edge it jumps rather than sliding back over
            const near = Math.abs(to[0] - from[0]) <= cell && Math.abs(to[1] - from[1]) <= cell;
            const x = near ? from[0] + (to[0] - from[0]) * glide : to[0];
            const y = near ? from[1] + (to[1] - from[1]) * glide : to[1];
            dot(x, y, cell * (index ? 0.42 : 0.5), color);
            if (index) continue;
            dot(x - cell * 0.17, y - cell * 0.1, cell * 0.13, RIBBON_COLORS.eye);
            dot(x + cell * 0.17, y - cell * 0.1, cell * 0.13, RIBBON_COLORS.eye);
            dot(x - cell * 0.17, y - cell * 0.1, cell * 0.06, RIBBON_COLORS.ink);
            dot(x + cell * 0.17, y - cell * 0.1, cell * 0.06, RIBBON_COLORS.ink);
            if (ribbon.seat === frame.me && frame.phase === "ready") {
                context.strokeStyle = RIBBON_COLORS.eye;
                context.lineWidth = 2;
                context.beginPath();
                context.arc(x, y, cell * 0.9, 0, Math.PI * 2);
                context.stroke();
            }
        }
    }
}
