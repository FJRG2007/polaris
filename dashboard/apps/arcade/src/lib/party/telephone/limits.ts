/** What a player of Scribble Chain may send, bounded and cleaned. */

import { z } from "zod";
import * as ink from "../draw/ink";

export const MAX_SENTENCE = 100;
/** Points one whole drawing holds, so a book stays light to send. */
export const MAX_SKETCH_POINTS = 6000;

// Control and invisible formatting characters, which would hide or reorder text
const UNPRINTABLE = /[\p{Cc}\p{Cf}]/gu;

export const sentenceSchema = z
    .string()
    .max(MAX_SENTENCE * 4)
    .transform((raw) => raw.replace(UNPRINTABLE, "").replace(/\s+/g, " ").trim())
    .pipe(z.string().max(MAX_SENTENCE));

const color = z
    .number()
    .int()
    .min(0)
    .max(ink.INK_COLORS.length - 1);
const x = z.number().int().min(0).max(ink.CANVAS_WIDTH);
const y = z.number().int().min(0).max(ink.CANVAS_HEIGHT);

const opSchema = z.discriminatedUnion("do", [
    z
        .object({
            do: z.literal("line"),
            id: z.number().int().min(0).max(1_000_000),
            color,
            size: z
                .number()
                .int()
                .min(0)
                .max(ink.INK_SIZES.length - 1),
            /** Flat pairs: x, y, x, y. */
            points: z
                .array(z.number().int().min(0).max(ink.CANVAS_WIDTH))
                .min(2)
                .max(ink.MAX_STROKE_POINTS * 2)
                .refine((flat) => flat.length % 2 === 0)
        })
        .strict(),
    z.object({ do: z.literal("fill"), color, x, y }).strict(),
    z.object({ do: z.literal("clear") }).strict()
]);

/** Whether a drawing is within what one page may weigh. */
export const fits = (ops: readonly ink.InkOp[]): boolean =>
    ops.reduce((sum, op) => sum + (op.do === "line" ? op.points.length / 2 : 0), 0) <=
        MAX_SKETCH_POINTS && ops.filter((op) => op.do === "fill").length <= ink.MAX_FILLS;

export const sketchSchema = z.array(opSchema).max(ink.MAX_OPS).refine(fits);
