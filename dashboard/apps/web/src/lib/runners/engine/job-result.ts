/**
 * How a job handed to the worker ended, read out of its container's log: the one
 * line `worker-driver.mjs` prints after the job.
 */

import { z } from "zod";

export const JOB_RESULT_MARKER = "::polaris-result::";

const resultSchema = z.object({
    /** Null when the worker gave no result: it crashed or was killed. */
    result: z.enum(["succeeded", "succeededWithIssues", "failed", "canceled", "skipped", "abandoned"]).nullable(),
    exitCode: z.number().int(),
    /** Whether the worker got as far as reporting the job. */
    reported: z.boolean(),
    outputs: z.record(z.string()),
    truncated: z.boolean()
});

export type JobResult = z.infer<typeof resultSchema>;

/** Newest wins: the driver prints last. Only a line that starts with the marker
 *  counts, which no line of the job's log does: each of those starts with its
 *  time. */
export function resultFromLog(log: string): JobResult | null {
    const last = log.split(/\r?\n/).filter((line) => line.startsWith(JOB_RESULT_MARKER)).at(-1);
    if (!last) return null;
    try {
        const parsed = resultSchema.safeParse(JSON.parse(last.slice(JOB_RESULT_MARKER.length)));
        return parsed.success ? parsed.data : null;
    } catch {
        return null;
    }
}
