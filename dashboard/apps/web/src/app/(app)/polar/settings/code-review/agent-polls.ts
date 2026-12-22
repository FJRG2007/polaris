/**
 * What the agent repository screens read when they open, asked through routes (see
 * `lib/poll-route`): server actions from one tab run one at a time, so a read
 * on open waited behind every other one, and a press waited behind them all.
 * Each answers exactly what the action it replaces answers.
 */

import { readPoll } from "@/lib/poll-fetch";
import type { RunsQuery } from "@/lib/code-review/runs";
import type * as agentsActionsModule from "@/app/(app)/polar/settings/code-review/agent-actions";

type Answer<F extends (...args: never[]) => Promise<unknown>> = Awaited<ReturnType<F>>;

export const repoAdvice = (
    input: Parameters<typeof agentsActionsModule.adviseRepoAction>[0],
    signal?: AbortSignal
) =>
    readPoll<Answer<typeof agentsActionsModule.adviseRepoAction>>(
        "/api/agents/repo-advice",
        { input: JSON.stringify(input) },
        signal
    );

export const repoModels = (signal?: AbortSignal) =>
    readPoll<Answer<typeof agentsActionsModule.repoModelChoicesAction>>(
        "/api/agents/repo-models",
        {},
        signal
    );

/** Asked again every few seconds while a run is going. */
export const reviewRuns = (input: RunsQuery, signal?: AbortSignal) =>
    readPoll<Answer<typeof agentsActionsModule.listReviewRunsAction>>(
        "/api/code-review/runs",
        { input: JSON.stringify(input) },
        signal
    );
