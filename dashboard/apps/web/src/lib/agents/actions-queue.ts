/**
 * Where a run really goes when its repository is set to GitHub Actions and the
 * Actions queue is backed up: on this instance, when it can start containers.
 * Waiting behind a saturated queue is the failure this avoids; the run records
 * the place it happened.
 */

import type { AgentExecution } from "@polaris/core";
import { queuedActionsRuns } from "@/lib/github-service";
import { getCapabilities } from "@polaris/config";

/** Queued runs from which the Actions queue counts as busy. */
export const ACTIONS_BUSY_AT = 5;

/** The execution a run uses. Pure. An unknown queue (null) never moves a run. */
export function executionFor(input: {
    configured: AgentExecution;
    queued: number | null;
    serverCapable: boolean;
}): AgentExecution {
    if (input.configured !== "actions" || !input.serverCapable) return input.configured;
    return input.queued !== null && input.queued >= ACTIONS_BUSY_AT ? "server" : input.configured;
}

export async function effectiveExecution(repo: {
    execution: string;
    repoFullName: string;
}): Promise<AgentExecution> {
    const configured = repo.execution as AgentExecution;
    if (configured !== "actions" || !getCapabilities().docker) return configured;
    return executionFor({
        configured,
        queued: await queuedActionsRuns(repo.repoFullName),
        serverCapable: true
    });
}
