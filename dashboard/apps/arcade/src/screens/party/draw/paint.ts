/** Puts a drawing's steps on a canvas of the fixed grid's size. */

import type { InkOp } from "../../../lib/party/draw/ink";
import { CANVAS_HEIGHT, CANVAS_WIDTH, INK_COLORS, INK_SIZES } from "../../../lib/party/draw/ink";

/** How far a pixel may be from the one pressed and still be filled, which takes
 *  in the soft edge of a stroke. */
const TOLERANCE = 96;

function blank(context: CanvasRenderingContext2D) {
    context.fillStyle = INK_COLORS[0];
    context.fillRect(0, 0, CANVAS_WIDTH, CANVAS_HEIGHT);
}

/** A stroke from its point number `from` on. */
function line(context: CanvasRenderingContext2D, op: InkOp & { do: "line" }, from: number) {
    const { points } = op;
    const width = INK_SIZES[op.size]!;
    context.strokeStyle = context.fillStyle = INK_COLORS[op.color]!;
    context.lineWidth = width;
    context.lineCap = context.lineJoin = "round";
    // One point is a dot
    if (points.length === 2) {
        context.beginPath();
        context.arc(points[0]!, points[1]!, width / 2, 0, Math.PI * 2);
        context.fill();
        return;
    }
    const start = Math.max(0, from - 1) * 2;
    context.beginPath();
    context.moveTo(points[start]!, points[start + 1]!);
    for (let at = start + 2; at < points.length; at += 2)
        context.lineTo(points[at]!, points[at + 1]!);
    context.stroke();
}

function flood(context: CanvasRenderingContext2D, x: number, y: number, color: string) {
    const image = context.getImageData(0, 0, CANVAS_WIDTH, CANVAS_HEIGHT);
    const { data } = image;
    const at = Math.min(y, CANVAS_HEIGHT - 1) * CANVAS_WIDTH + Math.min(x, CANVAS_WIDTH - 1);
    const [red, green, blue] = [1, 3, 5].map((from) => parseInt(color.slice(from, from + 2), 16));
    const seed = [data[at * 4]!, data[at * 4 + 1]!, data[at * 4 + 2]!];
    const same = (pixel: number) =>
        Math.abs(data[pixel * 4]! - seed[0]!) +
            Math.abs(data[pixel * 4 + 1]! - seed[1]!) +
            Math.abs(data[pixel * 4 + 2]! - seed[2]!) <=
        TOLERANCE;
    const seen = new Uint8Array(CANVAS_WIDTH * CANVAS_HEIGHT);
    const waiting = [at];
    seen[at] = 1;
    while (waiting.length) {
        const pixel = waiting.pop()!;
        data[pixel * 4] = red!;
        data[pixel * 4 + 1] = green!;
        data[pixel * 4 + 2] = blue!;
        data[pixel * 4 + 3] = 255;
        const column = pixel % CANVAS_WIDTH;
        for (const next of [
            column > 0 ? pixel - 1 : -1,
            column < CANVAS_WIDTH - 1 ? pixel + 1 : -1,
            pixel - CANVAS_WIDTH,
            pixel + CANVAS_WIDTH
        ]) {
            if (next < 0 || next >= seen.length || seen[next] || !same(next)) continue;
            seen[next] = 1;
            waiting.push(next);
        }
    }
    context.putImageData(image, 0, 0);
}

function step(context: CanvasRenderingContext2D, op: InkOp) {
    if (op.do === "line") line(context, op, 0);
    else if (op.do === "fill") flood(context, op.x, op.y, INK_COLORS[op.color]!);
    else blank(context);
}

/**
 * Brings the canvas from the steps already on it to `ops`, drawing only what is
 * new: everything again where a step was taken back or changed.
 */
export function paint(
    context: CanvasRenderingContext2D,
    drawn: readonly InkOp[],
    ops: readonly InkOp[]
) {
    const last = drawn.length - 1;
    let from = drawn.length;
    let again = !drawn.length || ops.length < drawn.length;
    for (let index = 0; !again && index < drawn.length; index += 1) {
        const [was, is] = [drawn[index]!, ops[index]!];
        if (was === is) continue;
        // The stroke still being drawn has grown
        if (index === last && was.do === "line" && is.do === "line" && was.id === is.id)
            line(context, is, was.points.length / 2);
        else again = true;
    }
    if (again) {
        blank(context);
        from = 0;
    }
    for (const op of ops.slice(from)) step(context, op);
}
