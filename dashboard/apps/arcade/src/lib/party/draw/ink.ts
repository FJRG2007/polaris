/**
 * A drawing as compact data: strokes of points on a fixed grid, fills, undo and
 * clear. The server and every screen apply the same changes to the same list,
 * so only the changes travel. Every bound is here.
 */

import { z } from "zod";

export const CANVAS_WIDTH = 1000;
export const CANVAS_HEIGHT = 750;
/** The first color is the paper, so it is also the eraser. */
export const INK_COLORS = [
    "#ffffff",
    "#111827",
    "#6b7280",
    "#dc2626",
    "#f97316",
    "#facc15",
    "#16a34a",
    "#0ea5e9",
    "#1d4ed8",
    "#7c3aed",
    "#ec4899",
    "#92400e"
] as const;
export const INK_SIZES = [4, 10, 22, 44] as const;

/** Points one message carries, one stroke holds and one drawing holds. */
export const MAX_BATCH_POINTS = 200;
export const MAX_STROKE_POINTS = 2000;
export const MAX_DRAWING_POINTS = 20_000;
export const MAX_OPS = 600;
/** A fill is costly to redraw on every screen. */
export const MAX_FILLS = 60;

const color = z
    .number()
    .int()
    .min(0)
    .max(INK_COLORS.length - 1);
const x = z.number().int().min(0).max(CANVAS_WIDTH);
const y = z.number().int().min(0).max(CANVAS_HEIGHT);

/** Flat pairs: x, y, x, y. */
const points = z
    .array(z.number().int().min(0).max(CANVAS_WIDTH))
    .min(2)
    .max(MAX_BATCH_POINTS * 2)
    .refine(
        (flat) =>
            flat.length % 2 === 0 &&
            flat.every((value, index) => index % 2 === 0 || value <= CANVAS_HEIGHT)
    );

export const inkSchema = z.discriminatedUnion("do", [
    z
        .object({
            do: z.literal("line"),
            /** The stroke these points belong to: the same one again extends it. */
            id: z.number().int().min(0).max(1_000_000),
            color,
            size: z
                .number()
                .int()
                .min(0)
                .max(INK_SIZES.length - 1),
            points
        })
        .strict(),
    z.object({ do: z.literal("fill"), color, x, y }).strict(),
    z.object({ do: z.literal("undo") }).strict(),
    z.object({ do: z.literal("clear") }).strict()
]);

export type InkChange = z.infer<typeof inkSchema>;
export type InkOp = Exclude<InkChange, { do: "undo" }>;

/** The drawing after a change, or null where it changes nothing or is too much. */
export function applyInk(ops: readonly InkOp[], change: InkChange): readonly InkOp[] | null {
    if (change.do === "undo") return ops.length ? ops.slice(0, -1) : null;
    // A clearing is a step like any other, so undo brings the drawing back
    if (change.do === "clear") {
        const blank = !ops.length || ops.at(-1)?.do === "clear";
        return blank || ops.length >= MAX_OPS ? null : [...ops, change];
    }
    if (change.do === "fill") {
        const fills = ops.filter((op) => op.do === "fill").length;
        return fills < MAX_FILLS && ops.length < MAX_OPS ? [...ops, change] : null;
    }
    const total = ops.reduce((sum, op) => sum + (op.do === "line" ? op.points.length / 2 : 0), 0);
    if (total + change.points.length / 2 > MAX_DRAWING_POINTS) return null;
    const last = ops.at(-1);
    if (last?.do === "line" && last.id === change.id) {
        if ((last.points.length + change.points.length) / 2 > MAX_STROKE_POINTS) return null;
        return [...ops.slice(0, -1), { ...last, points: [...last.points, ...change.points] }];
    }
    return ops.length < MAX_OPS ? [...ops, change] : null;
}
