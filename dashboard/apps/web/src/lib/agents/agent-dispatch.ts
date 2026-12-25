/**
 * Starting a run, wherever it is configured to happen.
 *
 * One entry point for all three executions, because everything before the last
 * step is identical: open the run row, mint its token, and decide what the agent
 * is being asked to do. Only the final hand-off differs - a workflow dispatch for
 * the two GitHub schedules, a container for the one Polaris runs itself.
 *
 * A run row exists before any of that, so a dispatch GitHub refuses is a failed
 * run somebody can see rather than nothing at all.
 */

import { effectiveExecution } from "@/lib/agents/actions-queue";
import { prisma } from "@polaris/db";
import { appBaseUrl, publicAppUrl } from "@/lib/domain-service";
import { githubAppInstallationToken } from "@/lib/github-service";
import { withDeadline } from "@/lib/agents/session-start-deadline";
import { startWaitingServerRuns } from "@/lib/agents/server-run-slots";
import { createAgentRun, finishAgentRun, RunOpenError } from "@/lib/agents/agent-run-service";
import { runAccountName } from "@/lib/agents/run-account";
import { resolveRepoModel } from "@/lib/agents/repo-model-resolve";
import { isInstanceModel } from "@/lib/agents/repo-model";
import { checkUsageLimits } from "@/lib/agents/agent-usage-limits";
import { pauseStops, readAgentPause } from "@/lib/agents/agent-pause";
import { AGENT_WORKFLOW_PATH, type AgentExecution, type AgentTrigger } from "@polaris/core";
import { TIMEOUT_MINUTES } from "@/lib/agents/run-deadline";
import { installWorkflow, renderWorkflow, resolveRunsOn } from "@/lib/agents/agent-workflow";

/** How long somebody starting a run by hand waits to hear that it could not. */
const START_ANSWER_MS = 5 * 1000;

export interface DispatchInput {
    /** The enabled repository row. */
    repo: {
        id: string;
        /** Whose it is - the principal a usage ceiling is counted against, and
         *  whose provider keys the run spends. */
        ownerId: string;
        repoFullName: string;
        execution: string;
        poolId: string | null;
        model: string;
        installationId: string;
    };
    trigger: AgentTrigger;
    /** The run's own id, from `deliveryRunId`: asked for twice, it starts once. */
    id?: string | null;
    /** What the agent is being asked to do. For a webhook this is the event
     *  payload, which the runtime knows how to read; for a manual run it is the
     *  operator's own words. */
    prompt: string;
    mode?: string | null;
    /** What the issue or pull request is called, shown in the list of runs. */
    title?: string | null;
    /** Somebody pressed for this one, so a pause on automatic runs does not
     *  stop it whatever first started it. */
    byHand?: boolean;
    /** The operator's instructions, when an automation step gave them; absent
     *  reads the repository's own rules at run-context time. */
    instructions?: string | null;
    issueNumber?: number | null;
    prNumber?: number | null;
    /** The pull request's head commit, kept so a screen can say what was reviewed. */
    headSha?: string | null;
    startedById?: string | null;
    /** Names the request, so it opens one run however often it arrives. */
    dispatchKey?: string;
    /** Which try this is on the fallback chain, and the run it followed. Absent
     *  on a first attempt, which is every run somebody asks for directly. */
    attempt?: number;
    parentRunId?: string | null;
    /** Start nothing while this pull request has a run not yet ended. */
    onePerPull?: boolean;
}

export interface DispatchResult {
    /** Absent when nothing was opened - a usage ceiling refused the run before
     *  there was one, which is not the same as a run that failed, or the same
     *  delivery had already started it. */
    runId?: string;
    error?: string;
    /** Nothing was opened: `onePerPull` found a run already going. */
    busy?: boolean;
}

/**
 * Open a run and hand it to whatever is going to execute it.
 *
 * A failure after the row exists closes the row out with the reason rather than
 * throwing it away: "GitHub refused the dispatch" is exactly the run somebody
 * needs to see, and a row that silently vanished would leave them looking for a
 * run that appears never to have been asked for.
 */
export async function dispatchRun(input: DispatchInput): Promise<DispatchResult> {
    const execution = await effectiveExecution(input.repo);

    // A paused account starts nothing on its own (`agent-pause.ts`); like a
    // ceiling, it is a run correctly prevented rather than one that failed.
    if (!input.byHand && pauseStops(input.trigger) && (await readAgentPause(input.repo.ownerId))) {
        void reportRefusal(execution, input, { kind: "paused" });
        // i18n-ignore stored with the run and said in the reader's words by lib/agents/words.ts
        return { error: "Automatic runs are paused." };
    }

    // Before the row, not after: a run refused for a usage ceiling never
    // happened, and opening one to close it out immediately would put a failure
    // on the screen for something that was correctly prevented. A deployment
    // with no ceilings set pays one read of an empty table.
    const verdict = await checkUsageLimits({
        ownerId: input.repo.ownerId,
        repoFullName: input.repo.repoFullName
    });
    if (!verdict.allowed) {
        void reportRefusal(execution, input, { kind: "usage-limit", resetsAt: verdict.resetsAt });
        // i18n-ignore stored with the run and said in the reader's words by lib/agents/words.ts
        return { error: verdict.reason ?? "A usage limit stopped this run." };
    }

    // Automatic is settled now, so the run row, the context and the fallback
    // chain all name the model that actually runs.
    const model = await resolveRepoModel(input.repo.ownerId, input.repo.model);
    // i18n-ignore stored with the run, like the refusals above
    if (!model) return { error: "No AI provider is connected, so there is no model to run on." };
    // A model only this instance reaches is called through this instance's model
    // API, which a GitHub-hosted job can only do when it has a public address.
    // Refused here, in words, rather than as a job that starts and cannot connect.
    if (isInstanceModel(model) && execution === "actions" && !(await publicAppUrl())) {
        // i18n-ignore stored with the run and said in the reader's words by lib/agents/words.ts
        const error =
            "This model runs through Polaris, and GitHub's runners cannot reach this Polaris from the internet. Pick a model from an API key, or run this repository on your own runners.";
        return { error };
    }
    const created = await createAgentRun({
        id: input.id ?? null,
        repoId: input.repo.id,
        trigger: input.trigger,
        execution,
        model,
        mode: input.mode ?? null,
        prompt: input.prompt,
        title: input.title ?? null,
        accountName: await runAccountName(input.repo.ownerId, model),
        instructions: input.instructions ?? null,
        attempt: input.attempt ?? 1,
        parentRunId: input.parentRunId ?? null,
        issueNumber: input.issueNumber ?? null,
        prNumber: input.prNumber ?? null,
        headSha: input.headSha ?? null,
        startedById: input.startedById ?? null,
        dispatchKey: input.dispatchKey ?? null,
        onePerPull: input.onePerPull
    }).catch((caught: unknown) => {
        if (input.onePerPull && caught instanceof RunOpenError) return "busy" as const;
        // A duplicate request: somebody else already opened the run for it.
        if (input.dispatchKey && (caught as { code?: string }).code === "P2002") return null;
        throw caught;
    });
    if (created === "busy") return { busy: true };
    // The same delivery or request already started it.
    if (!created) return {};
    const runId = created.id;

    try {
        if (execution === "server") {
            // Queued until a slot is free; it may start now, or when one ends.
            // A start that failed closes the run with its reason, which somebody
            // starting one by hand is told when it comes quickly.
            const start = (await startWaitingServerRuns()).get(runId);
            if (start && input.trigger === "manual") {
                const error = await withDeadline(
                    start,
                    START_ANSWER_MS,
                    () => new Error("Still starting")
                ).catch(() => null);
                if (error) return { runId, error };
            }
        } else if (!(await (await import("@/lib/agents/limit-hold")).holdNewWorkflowRun(runId))) {
            await dispatchWorkflow({ ...input, runId, execution });
            // An earlier dispatch's failure is over once one goes through.
            await prisma.agentRepo
                .updateMany({
                    where: { id: input.repo.id, error: { not: null } },
                    data: { error: null }
                })
                .catch(() => undefined);
        }
        return { runId };
    } catch (caught) {
        const message = caught instanceof Error ? caught.message : "The run could not be started";
        await finishAgentRun(runId, { state: "failed", error: message });
        await prisma.agentRepo
            .update({ where: { id: input.repo.id }, data: { error: message } })
            .catch(() => undefined);
        return { runId, error: message };
    }
}

/** Say a refused server review on its pull request. Loaded when needed, as the
 *  status of a run is. Never throws. */
async function reportRefusal(
    execution: AgentExecution,
    input: DispatchInput,
    refusal: import("./run-status-comment").RunRefusal
): Promise<void> {
    if (execution !== "server" || !input.prNumber) return;
    try {
        const { reportRunRefused } = await import("./run-status-comment");
        await reportRunRefused(input.repo.repoFullName, input.prNumber, refusal);
    } catch (error) {
        console.error(`[agent-runs] could not report a refused run:`, error);
    }
}

/** Dispatch a workflow run that waited for a plan limit, from its own row. */
export async function redispatchRun(runId: string): Promise<void> {
    const run = await prisma.agentRun.findUnique({ where: { id: runId }, include: { repo: true } });
    if (!run) return;
    try {
        await dispatchWorkflow({
            repo: run.repo,
            trigger: run.trigger as AgentTrigger,
            prompt: run.prompt ?? "",
            runId,
            execution: run.execution as AgentExecution
        });
    } catch (caught) {
        const message = caught instanceof Error ? caught.message : "The run could not be started";
        await finishAgentRun(runId, { state: "failed", error: message });
    }
}

/**
 * Hand the run to GitHub Actions.
 *
 * The workflow is written first. It is idempotent and skips the commit when the
 * file already says what it should, so this is a cheap read on the common path
 * and the one thing that makes a repository whose settings just changed run with
 * the settings it just got.
 */
async function dispatchWorkflow(
    input: DispatchInput & { runId: string; execution: AgentExecution }
): Promise<void> {
    const [owner, repo] = input.repo.repoFullName.split("/");
    const token = await githubAppInstallationToken(owner);
    if (!token) {
        throw new Error(
            `Polaris has no GitHub App installation for ${owner}. An administrator connects one under Integrations.`
        );
    }

    const apiUrl = (await appBaseUrl()).replace(/\/+$/, "");
    const runsOn = await resolveRunsOn(input.execution, input.repo.poolId);
    const content = renderWorkflow({ apiUrl, runsOn, timeoutMinutes: TIMEOUT_MINUTES });

    const { changed } = await installWorkflow({
        token,
        repoFullName: input.repo.repoFullName,
        content
    });
    if (changed) {
        await prisma.agentRepo.update({
            where: { id: input.repo.id },
            data: { workflowInstalledAt: new Date() }
        });
    }

    const response = await fetch(
        `https://api.github.com/repos/${owner}/${repo}/actions/workflows/${encodeURIComponent(
            AGENT_WORKFLOW_PATH.split("/").pop() ?? ""
        )}/dispatches`,
        {
            method: "POST",
            headers: {
                Authorization: `Bearer ${token}`,
                Accept: "application/vnd.github+json",
                "Content-Type": "application/json",
                "User-Agent": "polaris",
                "X-GitHub-Api-Version": "2022-11-28"
            },
            body: JSON.stringify({
                // Dispatched against the default branch. The agent checks out
                // whatever it actually needs once it is running, and a workflow
                // only GitHub can start has to be on a branch GitHub knows.
                ref: await defaultBranch(owner ?? "", repo ?? "", token),
                inputs: { prompt: input.prompt, run_id: input.runId }
            })
        }
    );

    if (!response.ok) {
        // A workflow file that has just been committed is not immediately
        // dispatchable: GitHub has to register it first. Saying so is the
        // difference between "try again in a moment" and "something is broken".
        if (response.status === 404) {
            throw new Error(
                changed
                    ? "GitHub has not registered the workflow file yet. It was just written, so try again in a moment."
                    : "GitHub could not find the agent workflow in this repository."
            );
        }
        throw new Error(`GitHub returned ${response.status} starting the workflow`);
    }
}

async function defaultBranch(owner: string, repo: string, token: string): Promise<string> {
    const response = await fetch(`https://api.github.com/repos/${owner}/${repo}`, {
        headers: {
            Authorization: `Bearer ${token}`,
            Accept: "application/vnd.github+json",
            "User-Agent": "polaris",
            "X-GitHub-Api-Version": "2022-11-28"
        },
        cache: "no-store"
    });
    if (!response.ok) throw new Error(`GitHub returned ${response.status} reading the repository`);
    const body = (await response.json()) as { default_branch?: string };
    return body.default_branch || "main";
}
