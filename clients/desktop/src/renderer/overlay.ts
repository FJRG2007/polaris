/**
 * The see-through window over a shared display or window: draws the strokes
 * the call hands it, with the name of whoever is drawing beside their pen, and
 * fades each a few seconds after its last point, the way the room's screens do.
 */

import { byId } from "./dom";
import { addShown, markSchema, nameTags, shownAlpha, type ShownStroke } from "@/shared/annotate";

const canvas = byId<HTMLCanvasElement>("board");
const board = new Map<string, ShownStroke>();
let frame = 0;

function paint(): void {
    frame = 0;
    const ratio = window.devicePixelRatio || 1;
    const width = window.innerWidth;
    const height = window.innerHeight;
    if (canvas.width !== Math.round(width * ratio)) canvas.width = Math.round(width * ratio);
    if (canvas.height !== Math.round(height * ratio)) canvas.height = Math.round(height * ratio);
    const context = canvas.getContext("2d");
    if (!context) return;
    context.setTransform(ratio, 0, 0, ratio, 0, 0);
    context.clearRect(0, 0, width, height);
    context.lineCap = "round";
    context.lineJoin = "round";
    context.lineWidth = Math.max(3, Math.min(width, height) / 220);
    const now = Date.now();
    for (const [key, stroke] of board) {
        const alpha = shownAlpha(stroke, now);
        if (alpha <= 0) {
            board.delete(key);
            continue;
        }
        context.globalAlpha = alpha;
        context.strokeStyle = stroke.color;
        context.beginPath();
        stroke.points.forEach(([x, y], index) => {
            if (index === 0) context.moveTo(x * width, y * height);
            else context.lineTo(x * width, y * height);
        });
        // A tap is a dot: a line to where it started draws nothing.
        const [first] = stroke.points;
        if (stroke.points.length === 1 && first) context.lineTo(first[0] * width + 0.1, first[1] * height);
        context.stroke();
    }
    for (const tag of nameTags(board)) {
        context.globalAlpha = shownAlpha(tag, now);
        drawTag(context, tag.name, tag.color, tag.at[0] * width, tag.at[1] * height, width, height);
    }
    context.globalAlpha = 1;
    if (board.size > 0) frame = requestAnimationFrame(paint);
}

/** A name in a pill of the pen's color, just below and right of the pen,
 *  kept inside the window. Canvas text, so a name is never markup. */
function drawTag(context: CanvasRenderingContext2D, name: string, color: string, x: number, y: number, width: number, height: number): void {
    context.font = "600 12px system-ui, sans-serif";
    const text = name.length > 32 ? `${name.slice(0, 31)}...` : name;
    const padding = 6;
    const boxWidth = context.measureText(text).width + padding * 2;
    const boxHeight = 20;
    const left = Math.min(Math.max(0, x + 10), width - boxWidth);
    const top = Math.min(Math.max(0, y + 10), height - boxHeight);
    context.fillStyle = color;
    context.beginPath();
    context.roundRect(left, top, boxWidth, boxHeight, 6);
    context.fill();
    context.fillStyle = readableOn(color);
    context.textBaseline = "middle";
    context.fillText(text, left + padding, top + boxHeight / 2);
}

/** Black on a light pen, white on a dark one. */
function readableOn(color: string): string {
    const value = Number.parseInt(color.slice(1), 16);
    const luma = 0.299 * ((value >> 16) & 255) + 0.587 * ((value >> 8) & 255) + 0.114 * (value & 255);
    return luma > 160 ? "#111111" : "#ffffff";
}

window.polarisLocal.overlay.onStroke((raw) => {
    const stroke = markSchema.safeParse(raw);
    if (!stroke.success) return;
    addShown(board, stroke.data, Date.now());
    if (!frame) frame = requestAnimationFrame(paint);
});
