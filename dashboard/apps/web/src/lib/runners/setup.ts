/**
 * How far somebody has got with Polaris Runners, read from what is really there
 * rather than remembered, so a step undone later shows as undone again.
 */

import { prisma } from "@polaris/db";
import { listServedRepos } from "./served-repos";
import { getGithubStatus } from "@/lib/github-service";
import { listCiRepos, listWorkflows, movesJobs, readCiChoice } from "./ci-repos";

export const SETUP_STEPS = ["github", "repository", "machine", "workflow", "job"] as const;
export type SetupStepId = (typeof SETUP_STEPS)[number];

export interface SetupStep {
    readonly id: SetupStepId;
    readonly done: boolean;
    /** Where the step is done. */
    readonly href: string;
}

/** How many repositories are asked about their workflows. */
const ASKED = 5;

export interface SetupFacts {
    readonly github: boolean;
    readonly repository: string | null;
    readonly machine: boolean;
    readonly workflow: boolean;
    readonly job: boolean;
}

export function setupSteps(facts: SetupFacts): SetupStep[] {
    const repo = facts.repository ? `/apps/runners/repos/${facts.repository}` : null;
    const pools = "/apps/runners/pools";
    const href: Record<SetupStepId, string> = {
        github: "/admin/integrations",
        repository: pools,
        machine: pools,
        workflow: repo ? `${repo}?tab=settings` : pools,
        job: repo ? `${repo}?tab=runs` : pools
    };
    const done: Record<SetupStepId, boolean> = {
        github: facts.github,
        repository: facts.repository !== null,
        machine: facts.machine,
        workflow: facts.workflow,
        job: facts.job
    };
    return SETUP_STEPS.map((id) => ({ id, done: done[id], href: href[id] }));
}

/** Null once a job has run: there is nothing left to set up, and nothing is
 *  asked of GitHub to find that out. */
export async function readSetup(ownerId: string): Promise<SetupStep[] | null> {
    const seen = await prisma.runnerJob.findFirst({
        where: { pool: { ownerId }, busyAt: { not: null } },
        select: { id: true }
    });
    if (seen) return null;
    const [github, repos] = await Promise.all([getGithubStatus(), listServedRepos(ownerId)]);
    const moved = await Promise.all(
        (await listCiRepos(ownerId)).slice(0, ASKED).map(async (repo) => {
            const [{ choice }, files] = await Promise.all([readCiChoice(repo), listWorkflows(repo)]);
            return Boolean(choice && movesJobs(choice) && files?.some((file) => file.plan.adopted));
        })
    );
    return setupSteps({
        github: github.connected,
        repository: repos.find((repo) => repo.repo)?.key ?? null,
        machine: repos.some((repo) => repo.pools.some((pool) => pool.up)),
        workflow: moved.includes(true),
        job: false
    });
}
