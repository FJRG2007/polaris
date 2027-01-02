/**
 * What a person wants done their way each time an agent, or Polar, does one of
 * the recurring jobs of a repository. Shared by the screen and the server.
 */

import { z } from "zod";

export const NOTED_JOBS = ["commit", "pull", "checks", "review", "conflicts"] as const;
export type NotedJob = (typeof NOTED_JOBS)[number];
export const JOB_NOTE_MAX = 2000;

const note = z.string().trim().max(JOB_NOTE_MAX).default("");
export const jobNotesSchema = z
    .object({ commit: note, pull: note, checks: note, review: note, conflicts: note })
    .strict();
export type JobNotes = z.infer<typeof jobNotesSchema>;

/** What is stored, or none at all for a value that no longer reads. */
export function readJobNotes(value: unknown): JobNotes {
    const parsed = jobNotesSchema.safeParse(value ?? {});
    return parsed.success ? parsed.data : jobNotesSchema.parse({});
}

/** The job's own text with the person's under it. */
export const withNote = (text: string, note: string): string =>
    text && note ? `${text}\n\n${note}` : text;
