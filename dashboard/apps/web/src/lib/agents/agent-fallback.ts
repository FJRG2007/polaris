/**
 * Trying somewhere else when a provider will not serve the run.
 *
 * A run refused for the account's rate ceiling, an empty balance, a rejected
 * key, a model that no longer exists or a window it could not fit in is not a
 * run that failed at its work - it never started. Until now that was the end of
 * it, and somebody had to notice and re-point the repository by hand, which on
 * a webhook-triggered run means noticing that nothing happened.
 *
 * So the repository carries an ordered list of models to try instead, and a
 * refusal moves to the next one. Three things keep that from being a way to burn
 * runners:
 *
 *   - Only the refusals above. A hang or an unclassified failure may have left
 *     commits behind, and re-running one elsewhere is a guess that spends money
 *     to make it.
 *   - The chain is bounded, and each attempt records its number, so a chain that
 *     refuses all the way down stops at its end rather than at a timeout.
 *   - A candidate whose provider this account holds no key for is skipped rather
 *     than dispatched. Starting a job to be told there is no credential is a
 *     minute of runner to learn what was already known here.
 */

import { prisma } from "@polaris/db";
import { providersFor } from "@/lib/agents/model-keys";
import { parseReport } from "@/lib/agents/run-report";
import { dispatchRun } from "@/lib/agents/agent-dispatch";
import { providerForModel } from "@/lib/agents/agent-providers";
import { resolveRepoModel } from "@/lib/agents/repo-model-resolve";
import { inheritedFallback } from "@/lib/agents/agent-defaults-service";
import { noticeRunsPausedForCredit } from "@/lib/agents/agent-notices";
import { CREDIT_FAILURE_KINDS, pauseAgentRuns, readAgentPause } from "@/lib/agents/agent-pause";
import { failureIsWorthRetrying, resolveModelChain, type AgentTrigger } from "@polaris/core";

/** What a decision to fall back produced, for the caller that wanted to know. */
export interface FallbackOutcome {
    /** The run that was started, when one was. */
    runId?: string;
    /** Why nothing was, in the words the run row already carries. Absent when a
     *  run started, and when there was simply nothing left to try. */
    reason?: string;
    /** Every model in the chain has been tried or has no usable provider key. */
    exhausted?: boolean;
}

/**
 * Consider a failed run for a retry on the next model, and start one if there
 * is a next model to start it on.
 *
 * Safe to call on any finished run: everything that is not a provider refusal
 * returns immediately, and a repository with no chain configured is the common
 * case and costs one read.
 */
export async function considerFallback(runId: string): Promise<FallbackOutcome> {
    const run = await prisma.agentRun.findUnique({
        where: { id: runId },
        select: { state: true, failureKind: true, repo: { select: { ownerId: true } } }
    });
    const outcome = await fallBack(runId);
    // Out of credit with nowhere left to fall back to: every run after this one
    // would fail the same way, so the account's automatic runs stop until
    // somebody resumes them.
    if (
        run?.state === "failed" &&
        run.repo &&
        CREDIT_FAILURE_KINDS.includes(run.failureKind ?? "") &&
        outcome.exhausted
    ) {
        const held = await readAgentPause(run.repo.ownerId);
        if (!held) {
            await pauseAgentRuns(run.repo.ownerId, "credits");
            await noticeRunsPausedForCredit(run.repo.ownerId, runId);
        }
    }
    return outcome;
}

async function fallBack(runId: string): Promise<FallbackOutcome> {
    const run = await prisma.agentRun.findUnique({
        where: { id: runId },
        select: {
            id: true,
            state: true,
            model: true,
            attempt: true,
            failureKind: true,
            trigger: true,
            mode: true,
            issueNumber: true,
            prNumber: true,
            headSha: true,
            startedById: true,
            createdAt: true,
            parentRunId: true,
            prompt: true,
            report: true,
            title: true,
            instructions: true,
            repo: {
                select: {
                    id: true,
                    ownerId: true,
                    repoFullName: true,
                    execution: true,
                    poolId: true,
                    model: true,
                    installationId: true,
                    enabled: true
                }
            }
        }
    });
    if (!run || run.state !== "failed" || !run.repo?.enabled) return {};
    if (!failureIsWorthRetrying(run.failureKind)) return {};
    // Its review is on the pull request already: again would post it twice.
    if (parseReport(run.report).review) return {};

    const { left, next } = await nextFallback(run.repo, run.attempt);
    if (!left) return { exhausted: true };
    if (!next) {
        return {
            reason: "No model left in the fallback list has a provider key this account can use.",
            exhausted: true
        };
    }

    // Only a run somebody pressed for starts while the account is paused, so one
    // opened since then is that press, and so is the rest of its chain.
    const pause = await readAgentPause(run.repo.ownerId);
    const byHand = pause !== null && run.createdAt >= new Date(pause.since);

    const result = await dispatchRun({
        repo: { ...run.repo, model: next.model },
        byHand,
        trigger: run.trigger as AgentTrigger,
        prompt: run.prompt ?? "",
        title: run.title,
        instructions: run.instructions,
        mode: run.mode,
        issueNumber: run.issueNumber,
        prNumber: run.prNumber,
        headSha: run.headSha,
        startedById: run.startedById,
        attempt: next.attempt,
        // The chain hangs off the first run, not off the one before it, so the
        // screen can gather a whole chain with one read.
        parentRunId: run.parentRunId ?? run.id
    });
    return result.error ? { reason: result.error } : { runId: result.runId };
}

/**
 * The next model a run on its `attempt`th try would move to: whether the chain
 * has any `left`, and the first of them this account can use.
 */
export async function nextFallback(
    repo: { ownerId: string; repoFullName: string; model: string },
    attempt: number
): Promise<{ left: boolean; next: { model: string; attempt: number } | null }> {
    const chain = await modelChainFor(repo.ownerId, repo.repoFullName, repo.model);
    // The chain starts at the repository's own model, so attempt 1 used index 0.
    // Anything past the end means every candidate has now refused.
    const remaining = chain.slice(attempt);
    if (remaining.length === 0) return { left: false, next: null };
    const reachable = new Set(await providersFor(repo.ownerId));
    const model = remaining.find((candidate) => {
        const provider = providerForModel(candidate);
        // A raw specifier for a provider Polaris does not carry is somebody's
        // deliberate choice; it is not this module's place to refuse it.
        return !provider || reachable.has(provider.slug);
    });
    // Counted from the candidate actually used, not from the last attempt plus
    // one: a candidate skipped for having no key never ran, and charging the
    // chain for it would cut it short.
    return { left: true, next: model ? { model, attempt: chain.indexOf(model) + 1 } : null };
}

/** The models to try for this repository, most preferred first. */
async function modelChainFor(
    ownerId: string,
    repoFullName: string,
    model: string
): Promise<string[]> {
    const tiers = await inheritedFallback(ownerId, repoFullName);
    // An Automatic repository's chain starts at the model Automatic picked.
    return resolveModelChain(await resolveRepoModel(ownerId, model), ...tiers);
}
