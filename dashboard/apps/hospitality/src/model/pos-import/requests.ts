/**
 * What the screens, the API and the MCP tools send to run an import from
 * another point of sale: one schema per step, shared so the three ask the
 * same thing of the same input.
 */

import { z } from "zod";
import { POS_SOURCES, posMappingsSchema } from "./bundle";

/** At most this many parts, each at most this long: a 40 MB file is far past any real menu and customer list. */
export const POS_IMPORT_MAX_CHUNKS = 40;
export const POS_IMPORT_MAX_CHUNK = 1_000_000;

const runId = z.string().uuid();
const choices = z.record(z.string().uuid(), z.enum(["add", "skip", "price"])).refine((c) => Object.keys(c).length <= 5000);

export const posImportStartInput = z.object({
    venueId: z.string().uuid(),
    source: z.enum(POS_SOURCES),
    chunks: z.number().int().min(1).max(POS_IMPORT_MAX_CHUNKS)
});

/** One part of the file; `index` counts from 0 and parts arrive in order. */
export const posImportAppendInput = z.object({
    runId,
    index: z.number().int().min(0).max(POS_IMPORT_MAX_CHUNKS - 1),
    text: z.string().min(1).max(POS_IMPORT_MAX_CHUNK)
});

export const posImportRunInput = z.object({ runId });

export const posImportLatestInput = z.object({ venueId: z.string().uuid() });

export const posImportPreviewInput = z.object({
    runId,
    areaId: z.string().uuid().nullable().default(null),
    mappings: posMappingsSchema.default({ taxes: {}, stations: {} })
});

export const posImportCommitInput = posImportPreviewInput.extend({
    signature: z.string().max(1_000_000),
    choices: choices.default({})
});
