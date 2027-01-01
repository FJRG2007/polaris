/**
 * The `polaris-agent` line a reviewed commit shows in its list of checks.
 *
 * Written by the dashboard, not by the run, so a container that dies, a run
 * somebody cancels and a push that replaces it all end the line. It is read off
 * the newest review run of the commit at the moment of writing, so calls that
 * arrive out of order cannot put it back.
 *
 * A check run where the App may write one, a commit status where it may not.
 *
 * Server-only.
 */

import { prisma } from "@polaris/db";
import * as github from "@/lib/github-service";
import { publicAppUrl } from "@/lib/domain-service";
import { parseReport } from "@/lib/agents/run-report";
import { REVIEW_MODES } from "@/lib/code-review/review-rule";
import { publicRunReason } from "@/lib/agents/run-status-comment";

/** The check's name, which a branch rule may require. Never rename it. */
export const RUN_CHECK_NAME = "polaris-agent";

export interface CheckState {
    status: "in_progress" | "completed";
    conclusion?: "success" | "neutral" | "failure" | "cancelled";
    summary: string;
}

interface CheckedRun {
    state: string;
    startedAt: Date | null;
    heldUntil: Date | null;
    error: string | null;
    failureKind: string | null;
    report: string | null;
}

/** What the line says for a run. Pure. */
export function checkStateOf(run: CheckedRun): CheckState {
    if (run.state === "queued" || run.state === "running") {
        const summary =
            run.state === "queued" && run.heldUntil
                ? "Review waiting for the model plan limit"
                : run.state === "running" || run.startedAt
                  ? "Review in progress"
                  : "Review queued";
        return { status: "in_progress", summary };
    }
    if (run.state === "succeeded") {
        const review = parseReport(run.report).review;
        if (review?.hasFindings)
            return {
                status: "completed",
                conclusion: "neutral",
                summary: "Review posted with findings to look at"
            };
        return {
            status: "completed",
            conclusion: "success",
            summary: review ? "Review posted, nothing to fix" : "Review finished"
        };
    }
    const why = publicRunReason(run.error, run.failureKind);
    if (run.state === "cancelled")
        return {
            status: "completed",
            conclusion: "cancelled",
            summary: ["Review canceled", why].filter(Boolean).join(". ")
        };
    return {
        status: "completed",
        conclusion: "failure",
        summary: ["Review failed", why].filter(Boolean).join(". ")
    };
}

/** Whether a run is a review of a pull request, which is what gets a line. */
export function isReviewRun(run: {
    prNumber: number | null;
    mode: string | null;
    trigger: string;
}): boolean {
    if (run.prNumber === null) return false;
    if (run.mode !== null) return REVIEW_MODES.includes(run.mode);
    return run.trigger === "pr.opened" || run.trigger === "pr.updated";
}

interface Line {
    fullName: string;
    number: number;
    sha: string;
    state: CheckState;
    runId: string;
    /** Write only over a line already there. */
    onlyExisting?: boolean;
}

async function write(line: Line): Promise<void> {
    const [owner, repo] = line.fullName.split("/");
    if (!owner || !repo) return;
    const token = await github.githubAppInstallationToken(owner, {
        repositories: [repo],
        permissions: { checks: "write", statuses: "write" }
    });
    if (!token) return;
    const base = await publicAppUrl().catch(() => null);
    const link = base
        ? `${base.replace(/\/+$/, "")}/polar/code-review/runs?run=${line.runId}`
        : null;
    const { status, conclusion, summary } = line.state;
    const posted = await github.publishCheck({
        owner,
        repo,
        sha: line.sha,
        name: RUN_CHECK_NAME,
        status,
        conclusion,
        summary,
        detailsUrl: link,
        token,
        onlyExisting: line.onlyExisting,
        // A finished line is not reopened; a new one takes its place.
        freshWhenDone: status !== "completed"
    });
    // 403 is an App without the checks permission: a status says the same.
    if (posted.status !== 403 || line.onlyExisting) return;
    await github.publishCommitStatus({
        owner,
        repo,
        sha: line.sha,
        context: RUN_CHECK_NAME,
        state:
            status !== "completed"
                ? "pending"
                : conclusion === "failure"
                  ? "failure"
                  : conclusion === "cancelled"
                    ? "error"
                    : "success",
        description: summary,
        targetUrl: link ?? `https://github.com/${owner}/${repo}/pull/${line.number}`,
        token
    });
}

/** Writes to one pull request go one after another, so two cannot open two lines. */
const writing = new Map<string, Promise<void>>();

async function queued(key: string, task: () => Promise<void>): Promise<void> {
    const next = (writing.get(key) ?? Promise.resolve()).catch(() => undefined).then(task);
    writing.set(key, next);
    try {
        await next;
    } finally {
        if (writing.get(key) === next) writing.delete(key);
    }
}

async function headOf(fullName: string, number: number): Promise<string | null> {
    const { readReviewPull } = await import("@/lib/code-review/pull-requests");
    return (await readReviewPull(fullName, number))?.head.sha ?? null;
}

const RUN_FIELDS = {
    repoId: true,
    prNumber: true,
    headSha: true,
    mode: true,
    trigger: true,
    repo: { select: { repoFullName: true } }
} as const;

/** Bring the line of a run's commit up to date. Never throws: a check that
 *  cannot be written must not fail the run. */
export async function reportRunCheck(runId: string): Promise<void> {
    try {
        const run = await prisma.agentRun.findUnique({ where: { id: runId }, select: RUN_FIELDS });
        if (!run || !isReviewRun(run)) return;
        const number = run.prNumber!;
        const fullName = run.repo.repoFullName;
        await queued(`${fullName}#${number}`, async () => {
            let sha = run.headSha;
            if (!sha) {
                // A box ticked on the pull request knows its number, not its head.
                sha = await headOf(fullName, number);
                if (!sha) return;
                await prisma.agentRun.updateMany({
                    where: { id: runId, headSha: null },
                    data: { headSha: sha }
                });
            }
            const newest = await prisma.agentRun.findFirst({
                where: {
                    repoId: run.repoId,
                    prNumber: number,
                    headSha: sha,
                    OR: [
                        { mode: { in: [...REVIEW_MODES] } },
                        { mode: null, trigger: { in: ["pr.opened", "pr.updated"] } }
                    ]
                },
                orderBy: { createdAt: "desc" },
                select: {
                    id: true,
                    state: true,
                    startedAt: true,
                    heldUntil: true,
                    error: true,
                    failureKind: true,
                    report: true
                }
            });
            if (!newest) return;
            await write({ fullName, number, sha, runId: newest.id, state: checkStateOf(newest) });
        });
    } catch (error) {
        console.error(`[agent-runs] run ${runId}: could not write its check:`, error);
    }
}

/**
 * A run read a newer commit than the one it was started on: the line left on
 * the older one ends, and the newer one gets its own. Never throws.
 */
export async function moveRunCheck(runId: string, oldSha: string): Promise<void> {
    try {
        const run = await prisma.agentRun.findUnique({ where: { id: runId }, select: RUN_FIELDS });
        if (!run || !isReviewRun(run) || !run.headSha || run.headSha === oldSha) return;
        const number = run.prNumber!;
        const fullName = run.repo.repoFullName;
        const summary = `Reviewed the newer commit ${run.headSha.slice(0, 7)} instead`;
        await queued(`${fullName}#${number}`, () =>
            write({
                fullName,
                number,
                sha: oldSha,
                runId,
                onlyExisting: true,
                state: { status: "completed", conclusion: "neutral", summary }
            })
        );
        await reportRunCheck(runId);
    } catch (error) {
        console.error(`[agent-runs] run ${runId}: could not move its check:`, error);
    }
}
