/**
 * The webhook side of the history: a finished run or job of a repository a pool
 * serves is kept. The route does not wait for either, so neither throws.
 */

import { z } from "zod";
import * as notices from "./notices";
import * as history from "./history";

const repository = z.object({ full_name: z.string().min(3).max(140), default_branch: z.string().max(255).optional() });
const runEvent = z.object({ action: z.string(), repository, workflow_run: history.runSchema });
const jobEvent = z.object({ action: z.string(), repository, workflow_job: history.jobSchema });

const failed = (what: string) => (error: unknown) => console.error(`polaris: ${what} could not be kept:`, error);

export async function onWorkflowRun(payload: unknown): Promise<void> {
    const parsed = runEvent.safeParse(payload);
    if (!parsed.success || parsed.data.action !== "completed") return;
    const { repository: repo, workflow_run: run } = parsed.data;
    try {
        const owners = await history.servingOwners(repo.full_name);
        if (owners.length === 0) return;
        await history.recordRun(repo.full_name, run);
        await notices.onRunFinished(repo, run, owners);
        await history.pruneHistory();
    } catch (error) {
        failed("a finished run")(error);
    }
}

export async function onWorkflowJob(payload: unknown): Promise<void> {
    const parsed = jobEvent.safeParse(payload);
    if (!parsed.success || !["completed", "waiting"].includes(parsed.data.action)) return;
    const { action, repository: repo, workflow_job: job } = parsed.data;
    try {
        const owners = await history.servingOwners(repo.full_name);
        if (owners.length === 0) return;
        if (action === "completed") return await history.recordJob(repo.full_name, job);
        const told = { repoKey: repo.full_name, runId: job.run_id, attempt: job.run_attempt ?? 1 };
        await notices.onRunWaiting(told, owners, [job.workflow_name, job.name].filter(Boolean).join(" - "));
    } catch (error) {
        failed("a finished job")(error);
    }
}
