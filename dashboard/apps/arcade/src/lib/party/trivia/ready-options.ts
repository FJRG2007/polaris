/** What a ready-made quiz is asked for with: shared by the screen and the server,
 *  and free of the bank so no question reaches a screen's bundle. */

import { z } from "zod";
import { CATEGORIES } from "./options";
import { MAX_QUESTIONS } from "../schema";

export const READY_COUNTS = [10, 20, 30] as const;

export const readySchema = z
    .object({
        categories: z
            .array(z.enum(CATEGORIES))
            .min(1)
            .max(CATEGORIES.length)
            .refine((all) => new Set(all).size === all.length),
        count: z.number().int().min(5).max(MAX_QUESTIONS),
        title: z.string().trim().min(1).max(80),
        /** The questions' language; the reader's where left out. */
        language: z.enum(["en", "es"]).optional()
    })
    .strict();
export type ReadyQuiz = z.infer<typeof readySchema>;
