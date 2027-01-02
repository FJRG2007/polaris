/**
 * Telling a repository's pool owners what its pipelines did: a workflow failed
 * on the default branch, it recovered, a run of theirs failed on another branch,
 * a run is waiting for approval. A workflow that keeps failing on a branch is told
 * of once, until it passes.
 *
 * A notice is claimed in the database before it is sent, so a redelivered
 * webhook sends nothing. Workflow and branch names are the repository's own
 * text, carried as plain text.
 */

import { prisma } from "@polaris/db";
import type { HistoryRun } from "./history";
import { notify } from "@/lib/notifications/dispatch";
import { wordsFor } from "@/lib/notifications/notice-words";
import { connectionsForUsers } from "@/lib/connections/store";

interface Told {
    repoKey: string;
    runId: number;
    attempt: number;
}

type Kind = "failed" | "recovered" | "yourRunFailed" | "approval";

/** True for the one caller that gets to send this. */
async function claim({ repoKey, runId, attempt }: Told, kind: "finished" | "approval"): Promise<boolean> {
    const made = await prisma.runnerNotice.createMany({
        data: [{ repoKey, runId: BigInt(runId), attempt, kind }],
        skipDuplicates: true
    });
    return made.count > 0;
}

async function send(userId: string, kind: Kind, told: Told, detail: string): Promise<void> {
    const t = await wordsFor(userId, "notices");
    await notify({
        userId,
        event: `runners.${kind}`,
        title: t(`runners.${kind}`, { repo: told.repoKey }),
        body: detail.slice(0, 300),
        href: `/apps/runners/repos/${told.repoKey}/runs/${told.runId}`,
        dedupKey: `runners.${kind}:${told.repoKey}:${told.runId}:${told.attempt}`
    });
}

const detailOf = (parts: ReadonlyArray<string | null | undefined>) => parts.filter(Boolean).join(" - ");

export async function onRunWaiting(told: Told, owners: readonly string[], detail: string): Promise<void> {
    if (!(await claim(told, "approval"))) return;
    for (const userId of owners) await send(userId, "approval", told, detail);
}

export async function onRunFinished(
    repo: { full_name: string; default_branch?: string },
    run: HistoryRun,
    owners: readonly string[]
): Promise<void> {
    const told = { repoKey: repo.full_name, runId: run.id, attempt: run.run_attempt ?? 1 };
    const detail = detailOf([run.name, run.head_branch]);
    // A fork's pull request waiting for somebody to let it run.
    if (run.conclusion === "action_required") return onRunWaiting(told, owners, detail);

    const failed = ["failure", "timed_out", "startup_failure"].includes(run.conclusion);
    if (!failed && run.conclusion !== "success") return;
    // A fork's branch can be named like the default one without being it.
    const onDefault =
        run.head_branch === repo.default_branch &&
        !run.event.startsWith("pull_request") &&
        (!run.head_repository || run.head_repository.full_name === repo.full_name);
    const startedAt = new Date(run.run_started_at ?? run.created_at);
    const same = { repoKey: told.repoKey, workflow: run.name, branch: run.head_branch };
    const decided = { in: ["success", "failure"] };

    const before = () =>
        prisma.runnerHistoryRun.findFirst({
            where: { ...same, conclusion: decided, startedAt: { lt: startedAt } },
            orderBy: { startedAt: "desc" },
            select: { conclusion: true }
        });
    let recovered = false;
    if (onDefault) {
        // A delivery older than what the branch has since done says nothing now.
        const newer = await prisma.runnerHistoryRun.count({
            where: { ...same, conclusion: decided, startedAt: { gt: startedAt } }
        });
        if (newer > 0) return;
        if (!failed) recovered = (await before())?.conclusion === "failure";
    }
    if (!failed && !recovered) return;
    // Already told that it is broken.
    if (failed && (await before())?.conclusion === "failure") return;
    if (!(await claim(told, "finished"))) return;

    const actor = run.actor?.login.toLowerCase();
    const logins = failed && !onDefault && actor ? await connectionsForUsers("github", owners) : [];
    for (const userId of owners) {
        if (recovered) await send(userId, "recovered", told, detail);
        else if (onDefault) await send(userId, "failed", told, detail);
        else if (logins.some((entry) => entry.userId === userId && entry.label.toLowerCase() === actor)) {
            await send(userId, "yourRunFailed", told, detail);
        }
    }
}

async function sendUnavailable(
    userId: string,
    key: "github" | "stranded",
    repoKey: string,
    href: string,
    dedup: number
): Promise<void> {
    const t = await wordsFor(userId, "notices");
    await notify({
        userId,
        event: "runners.unavailable",
        title: t(`runners.${key}`, { repo: repoKey }),
        body: t(`runners.${key}Body`),
        href,
        dedupKey: `runners.${key}:${repoKey}:${dedup}`
    });
}

/** GitHub's machines stopped serving a repository's jobs. */
export async function onGithubTrouble(repoKey: string, incident: number, owners: readonly string[]): Promise<void> {
    for (const userId of owners) {
        await sendUnavailable(userId, "github", repoKey, `/apps/runners/repos/${repoKey}`, incident);
    }
}

/** A run waits for runners that are down, and Polaris cannot move it. */
export async function onRunStranded(
    told: { repoKey: string; runId: number },
    owners: readonly string[]
): Promise<void> {
    const href = `/apps/runners/repos/${told.repoKey}/runs/${told.runId}`;
    for (const userId of owners) await sendUnavailable(userId, "stranded", told.repoKey, href, told.runId);
}
