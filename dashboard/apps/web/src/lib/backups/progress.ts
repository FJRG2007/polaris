/**
 * What a backup run says about itself while it runs, kept on the job so a
 * reload or another tab reads the same thing the first one sees.
 *
 * Pure: the store (`progress-store.ts`) writes it, the screens draw it. Steps
 * are codes with parameters rather than sentences, so each reader says them in
 * its own language.
 */

import { z } from "zod";

/** The steps a run reports, each said as `progress.steps.<code>`. */
export const STEP_CODES = [
    "started",
    "reading",
    "read",
    "sealing",
    "sealed",
    "copying",
    "copied",
    "copyFailed",
    "pruning",
    "finished",
    "failed"
] as const;

export type StepCode = (typeof STEP_CODES)[number];

/** The newest steps kept on a job; a run has a handful per destination. */
export const MAX_STEPS = 40;

/** Below this much elapsed time a rate is noise, so no time left is promised. */
const MIN_ELAPSED_MS = 3_000;

/** Where the bar waits while the run is still going, so "full" means finished. */
const RUNNING_CEILING = 0.99;

const stepSchema = z.object({
    at: z.number().finite().nonnegative(),
    code: z.enum(STEP_CODES),
    /** Names and sizes the sentence mentions. Never a path or a raw error. */
    params: z.record(z.string(), z.union([z.string().max(200), z.number().finite()])).optional()
});

export const jobProgressSchema = z.object({
    /** Bytes finished across every stage of the run. */
    doneBytes: z.number().finite().nonnegative().catch(0),
    /** Bytes the whole run is expected to move, or null when nothing says. */
    totalBytes: z.number().finite().positive().nullable().catch(null),
    steps: z.array(stepSchema).max(MAX_STEPS).catch([]),
    /** Epoch ms of the last write, on the server's clock. */
    updatedAt: z.number().finite().nonnegative().catch(0)
});

export type JobProgress = z.infer<typeof jobProgressSchema>;
export type ProgressStep = z.infer<typeof stepSchema>;

/** What a screen is handed for a job: the stored facts plus what they imply. */
export interface JobProgressView extends JobProgress {
    /** 0..1 while running, 1 when it succeeded; null when no total is known. */
    readonly fraction: number | null;
    /** Milliseconds left, or null when it cannot be told. */
    readonly remainingMs: number | null;
    /** Running past what the last run's size said it would take. */
    readonly overdue: boolean;
}

/** Read the stored text, total: anything unreadable is no progress at all. */
export function parseProgress(raw: string | null | undefined): JobProgress | null {
    if (!raw) return null;
    try {
        const parsed = jobProgressSchema.safeParse(JSON.parse(raw));
        return parsed.success ? parsed.data : null;
    } catch {
        return null;
    }
}

/**
 * How long is left, from the bytes done against the bytes expected.
 *
 * Null - "cannot tell" - rather than a guess when there is no total, nothing
 * done yet, too little time to have a rate, or the run has passed the total
 * it was expected to be (the size it was told to expect was wrong).
 */
export function estimateRemainingMs(
    elapsedMs: number,
    doneBytes: number,
    totalBytes: number | null
): number | null {
    if (totalBytes === null || totalBytes <= 0) return null;
    if (doneBytes >= totalBytes) return null;
    if (doneBytes <= 0 || elapsedMs < MIN_ELAPSED_MS) return null;
    return Math.round(((totalBytes - doneBytes) * elapsedMs) / doneBytes);
}

/** The bar's position for a run still going. */
export function runningFraction(doneBytes: number, totalBytes: number | null): number | null {
    if (totalBytes === null || totalBytes <= 0) return null;
    return Math.min(RUNNING_CEILING, Math.max(0, doneBytes / totalBytes));
}

/** What a screen draws for one job. `now` is the server's clock. */
export function viewProgress(
    progress: JobProgress,
    job: { readonly status: string; readonly startedAt: number },
    now: number
): JobProgressView {
    if (job.status === "succeeded") {
        return { ...progress, fraction: 1, remainingMs: 0, overdue: false };
    }
    if (job.status !== "running") {
        return {
            ...progress,
            fraction: runningFraction(progress.doneBytes, progress.totalBytes),
            remainingMs: null,
            overdue: false
        };
    }
    const elapsed = Math.max(0, now - job.startedAt);
    const overdue = progress.totalBytes !== null && progress.doneBytes >= progress.totalBytes;
    return {
        ...progress,
        fraction: overdue
            ? RUNNING_CEILING
            : runningFraction(progress.doneBytes, progress.totalBytes),
        remainingMs: estimateRemainingMs(elapsed, progress.doneBytes, progress.totalBytes),
        overdue
    };
}

/** The same steps with one more at the end, the oldest dropped past the cap. */
export function withStep(
    steps: readonly ProgressStep[],
    code: StepCode,
    at: number,
    params?: Record<string, string | number>
): ProgressStep[] {
    const next: ProgressStep = params ? { at, code, params } : { at, code };
    return [...steps, next].slice(-MAX_STEPS);
}

/** Pre-run expectation: reading, sealing and one copy per remote destination. */
export function expectedWork(
    sourceBytes: number | null,
    remoteDestinations: number
): number | null {
    if (sourceBytes === null || sourceBytes <= 0) return null;
    return sourceBytes * (1 + 1 + remoteDestinations);
}
