/** What a wheel is made of, checked the same when sent and when read back from
 *  the ones saved on a device. */

import { z } from "zod";
import { WHEEL_MODES } from "./options";

export const MAX_SEGMENTS = 48;
export const MAX_LABEL = 40;
export const MAX_WEIGHT = 20;

// Control and invisible formatting characters, which would hide or reorder text
const UNPRINTABLE = /[\p{Cc}\p{Cf}]/gu;

export const segmentSchema = z
    .object({
        label: z
            .string()
            .max(MAX_LABEL * 4)
            .transform((raw) => raw.replace(UNPRINTABLE, "").replace(/\s+/g, " ").trim())
            .pipe(z.string().min(1).max(MAX_LABEL)),
        weight: z.number().int().min(1).max(MAX_WEIGHT)
    })
    .strict();

export const segmentsSchema = z.array(segmentSchema).min(1).max(MAX_SEGMENTS);
export type Segment = z.infer<typeof segmentSchema>;

export const savedWheelSchema = z
    .object({
        name: z.string().trim().min(1).max(40),
        segments: segmentsSchema,
        mode: z.enum(WHEEL_MODES)
    })
    .strict();
export type SavedWheel = z.infer<typeof savedWheelSchema>;
