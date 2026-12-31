/**
 * A change to very many devices outlasts a request: it runs on here and the screen
 * asks how it went. Kept in memory, a few at a time: after a restart the list
 * itself shows what held.
 *
 * Server-only.
 */

import type { BulkResult } from "./bulk";
import { randomUUID } from "node:crypto";

/** Up to this many devices are changed while the request waits. */
export const INLINE_MAX = 200;
const KEPT = 20;

export type JobState =
    | { readonly state: "running" }
    | { readonly state: "done"; readonly result: BulkResult }
    | { readonly state: "failed"; readonly error: unknown };

const jobs = new Map<string, { owner: string; now: JobState }>();

export function startJob(owner: string, work: () => Promise<BulkResult>): string {
    const id = randomUUID();
    const job: { owner: string; now: JobState } = { owner, now: { state: "running" } };
    jobs.set(id, job);
    for (const [old, one] of jobs)
        if (jobs.size > KEPT && one.now.state !== "running") jobs.delete(old);
    void work().then(
        (result) => (job.now = { state: "done", result }),
        (error: unknown) => (job.now = { state: "failed", error })
    );
    return id;
}

/** A job is its starter's alone. */
export function jobState(owner: string, id: string): JobState | null {
    const job = jobs.get(id);
    return job && job.owner === owner ? job.now : null;
}
