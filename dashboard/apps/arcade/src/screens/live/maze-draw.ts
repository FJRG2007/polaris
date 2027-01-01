/**
 * The hedge maze on a canvas. Everyone glides from the last frame to the newest;
 * the reader's own firefly or toad is run ahead along the corridors with the
 * same movement the server uses, so a turn shows at once.
 */

import { MARSH_COLORS } from "./colors";
import { TICK_MS } from "../../lib/live/types";
import { CORNER, travel } from "../../lib/live/maze/sim";
import type { MazeFrame } from "../../lib/live/maze/view";
import { mazeBoard, type Board } from "../../lib/live/maze/boards";

export interface MazeScene {
    frame: MazeFrame | null;
    before: MazeFrame | null;
    readonly eaten: Set<number>;
    at: number;
}

export const newMazeScene = (): MazeScene => ({
    frame: null,
    before: null,
    eaten: new Set(),
    at: 0
});

export function takeMazeFrame(scene: MazeScene, frame: MazeFrame, now: number): void {
    if (frame.full) scene.eaten.clear();
    for (const tile of frame.eaten) scene.eaten.add(tile);
    scene.before = frame.full ? null : scene.frame;
    scene.frame = frame;
    scene.at = now;
}

type Place = { x: number; y: number };

/** Between two places, without sliding across the maze at a wrap or a reset. */
function glide(from: readonly number[] | undefined, to: readonly number[], t: number): Place {
    if (!from || Math.abs(from[0]! - to[0]!) + Math.abs(from[1]! - to[1]!) > 2)
        return { x: to[0]!, y: to[1]! };
    return { x: from[0]! + (to[0]! - from[0]!) * t, y: from[1]! + (to[1]! - from[1]!) * t };
}

function ahead(
    board: Board,
    sight: readonly [number, number, number, ...unknown[]],
    want: number | null,
    length: number,
    cut = 0
): Place {
    const actor = { x: sight[0], y: sight[1], dir: sight[2], want: want ?? sight[2] };
    travel(board, actor, length, undefined, undefined, cut);
    return actor;
}

export function drawMaze(
    context: CanvasRenderingContext2D,
    scene: MazeScene,
    width: number,
    height: number,
    now: number,
    want: number | null,
    still: boolean
): void {
    context.setTransform(1, 0, 0, 1, 0, 0);
    context.fillStyle = MARSH_COLORS.night;
    context.fillRect(0, 0, width, height);
    const frame = scene.frame;
    if (!frame) return;
    const board = mazeBoard(frame.maze);
    const unit = Math.min(width / board.width, height / board.height);
    context.setTransform(
        unit,
        0,
        0,
        unit,
        (width - unit * board.width) / 2 + unit / 2,
        (height - unit * board.height) / 2 + unit / 2
    );
    const circle = (x: number, y: number, r: number, color: string) => {
        context.fillStyle = color;
        context.beginPath();
        context.arc(x, y, r, 0, Math.PI * 2);
        context.fill();
    };
    for (let tile = 0; tile < board.walls.length; tile++) {
        if (!board.walls[tile]) continue;
        const x = tile % board.width;
        const y = Math.floor(tile / board.width);
        context.fillStyle = MARSH_COLORS.hedge;
        context.beginPath();
        context.roundRect(x - 0.46, y - 0.46, 0.92, 0.92, 0.3);
        context.fill();
        circle(x - 0.15, y - 0.15, 0.09, MARSH_COLORS.leaf);
    }
    const pulse = still ? 1 : 1 + Math.sin(now / 180) * 0.2;
    for (const tile of board.dew) {
        if (scene.eaten.has(tile)) continue;
        const flare = board.flares.has(tile);
        circle(
            tile % board.width,
            Math.floor(tile / board.width),
            flare ? 0.27 * pulse : 0.1,
            flare ? MARSH_COLORS.flare : MARSH_COLORS.dew
        );
    }
    circle(board.pond % board.width, Math.floor(board.pond / board.width), 0.45, MARSH_COLORS.pond);
    if (frame.bonus !== null) {
        const x = frame.bonus % board.width;
        const y = Math.floor(frame.bonus / board.width);
        context.fillStyle = MARSH_COLORS.seed;
        context.beginPath();
        for (let point = 0; point < 10; point++) {
            const angle = (point * Math.PI) / 5 - Math.PI / 2;
            const r = point % 2 ? 0.18 : 0.42;
            context.lineTo(x + Math.cos(angle) * r, y + Math.sin(angle) * r);
        }
        context.fill();
    }

    const t = Math.min(1, (now - scene.at) / TICK_MS);
    const lead =
        frame.phase === "play" ? (frame.speed * Math.min(now - scene.at, TICK_MS * 2)) / 1000 : 0;
    frame.toads.forEach((toad, index) => {
        const mine = frame.me?.side === "toad" && frame.me.index === index;
        const { x, y } = mine
            ? ahead(board, toad, want, lead * 0.9)
            : glide(scene.before?.toads[index] as readonly number[] | undefined, toad as never, t);
        const mood = toad[3];
        if (mood !== 3) {
            const color =
                mood === 1
                    ? MARSH_COLORS.frightened
                    : mood === 2
                      ? still || Math.floor(now / 200) % 2
                          ? MARSH_COLORS.recovering
                          : MARSH_COLORS.frightened
                      : MARSH_COLORS.toads[index]!;
            circle(x, y + 0.08, 0.42, color);
            // Each toad wears its own mark, so they are told apart without color
            context.strokeStyle = MARSH_COLORS.ink;
            context.lineWidth = 0.07;
            context.beginPath();
            for (let mark = 0; mark <= index; mark++) {
                const mx = x - index * 0.07 + mark * 0.14;
                context.moveTo(mx, y + 0.2);
                context.lineTo(mx, y + 0.38);
            }
            context.stroke();
        }
        for (const side of [-1, 1]) {
            circle(x + side * 0.22, y - 0.24, 0.16, MARSH_COLORS.eye);
            circle(x + side * 0.22, y - 0.24, 0.07, MARSH_COLORS.ink);
        }
        if (mine) ring(context, x, y);
    });
    frame.runners.forEach((runner, index) => {
        const mine = frame.me?.side === "runner" && frame.me.index === index;
        const { x, y } = mine
            ? ahead(board, runner, want, lead, CORNER)
            : glide(
                  scene.before?.runners[index] as readonly number[] | undefined,
                  runner as never,
                  t
              );
        const color = MARSH_COLORS.fireflies[index % 4]!;
        context.globalAlpha = runner[5] && !still && Math.floor(now / 150) % 2 ? 0.4 : 1;
        context.globalAlpha *= 0.3;
        circle(x, y, 0.62 * pulse, color);
        context.globalAlpha = Math.min(1, context.globalAlpha / 0.3);
        const flap = still ? 0.6 : 0.4 + Math.abs(Math.sin(now / 90)) * 0.5;
        context.fillStyle = MARSH_COLORS.eye;
        for (const side of [-1, 1]) {
            context.beginPath();
            context.ellipse(
                x + side * 0.25,
                y - 0.18,
                0.2,
                0.34 * flap,
                side * 0.8,
                0,
                Math.PI * 2
            );
            context.fill();
        }
        circle(x, y, 0.3, color);
        circle(x - 0.1, y - 0.07, 0.05, MARSH_COLORS.ink);
        circle(x + 0.1, y - 0.07, 0.05, MARSH_COLORS.ink);
        context.globalAlpha = 1;
        if (mine) ring(context, x, y);
    });
}

/** Marks the reader's own. */
function ring(context: CanvasRenderingContext2D, x: number, y: number): void {
    context.strokeStyle = MARSH_COLORS.eye;
    context.lineWidth = 0.08;
    context.beginPath();
    context.arc(x, y, 0.6, 0, Math.PI * 2);
    context.stroke();
}
