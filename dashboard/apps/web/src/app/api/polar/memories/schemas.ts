/**
 * What the memory routes accept. Lengths are capped generously above the
 * note's own limits so a long field reaches `checkNote` and is answered with a
 * reason the screen has words for, while a request can never be large.
 */

import { z } from "zod";
import { MEMORY_BODY_MAX, MEMORY_KINDS, MEMORY_NAME_MAX } from "@/lib/polar/memory-notes";
import { POLAR_MEMORY_MAX_CHARS } from "@/lib/polar/shared";

/** Writes to the memory list, per person per minute. */
export const MEMORY_WRITES_PER_MINUTE = 60;

const name = z.string().max(MEMORY_NAME_MAX * 2);
const description = z.string().max(POLAR_MEMORY_MAX_CHARS * 2);
const body = z.string().max(MEMORY_BODY_MAX * 2);
const kind = z.enum(MEMORY_KINDS);
const projectId = z.string().uuid().nullable();

export const createSchema = z
    .object({
        name: name.optional(),
        description,
        kind: kind.optional(),
        body: body.optional(),
        projectId: projectId.optional(),
        pinned: z.boolean().optional()
    })
    .strict();

export const patchSchema = z
    .object({
        name: name.optional(),
        description: description.optional(),
        kind: kind.optional(),
        body: body.optional(),
        projectId: projectId.optional(),
        pinned: z.boolean().optional()
    })
    .strict()
    .refine((value) => Object.keys(value).length > 0);
