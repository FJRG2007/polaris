"use server";

/** The Pull requests page's actions: a page of open pull requests, review one
 *  now, and pause or resume its automatic reviews. */

import { z } from "zod";
import { prisma } from "@polaris/db";
import { revalidatePath } from "next/cache";
import { agentText } from "@/lib/agents/words";
import { polarShelfOrg } from "@/lib/polar/shelf";
import { requirePermission } from "@/lib/session";
import { getTranslations } from "@/lib/i18n/request";
import { dispatchRun } from "@/lib/agents/agent-dispatch";
import { CODE_REVIEW_PATH } from "@/lib/code-review/preferences";
import {
    isForkPull,
    listReviewPulls,
    pullActionSchema,
    pullsQuerySchema,
    readReviewPull,
    resolveReviewThreads,
    setPullPaused,
    type ReviewPullsPage
} from "@/lib/code-review/pull-requests";

type PullsError =
    | "request"
    | "notConnected"
    | "unreachable"
    | "closed"
    | "fork"
    | "running"
    | "resolve"
    | "failed";

async function say(key: PullsError): Promise<string> {
    const t = await getTranslations("polar");
    return t(`codeReview.pulls.errors.${key}`);
}

export async function listReviewPullsAction(
    input: unknown
): Promise<ReviewPullsPage | { error: string }> {
    const user = await requirePermission("agents.read");
    const parsed = pullsQuerySchema.safeParse(input);
    if (!parsed.success) return { error: await say("request") };
    try {
        const page = await listReviewPulls(user.id, await polarShelfOrg(user), parsed.data);
        const t = await getTranslations("agents");
        return {
            ...page,
            rows: page.rows.map((row) =>
                row.run?.reason
                    ? { ...row, run: { ...row.run, reason: agentText(t, row.run.reason) } }
                    : row
            )
        };
    } catch {
        return { error: await say("failed") };
    }
}

export async function reviewPullAction(input: unknown): Promise<{ runId?: string; error?: string }> {
    const user = await requirePermission("agents.manage");
    const parsed = pullActionSchema.extend({ full: z.boolean() }).safeParse(input);
    if (!parsed.success) return { error: await say("request") };
    const { repoId, number, full } = parsed.data;
    const repo = await prisma.agentRepo.findFirst({
        where: { id: repoId, ownerId: user.id, enabled: true }
    });
    if (!repo) return { error: await say("notConnected") };
    const pull = await readReviewPull(repo.repoFullName, number);
    if (!pull) return { error: await say("unreachable") };
    if (pull.state !== "open") return { error: await say("closed") };
    // The same refusal the webhook makes: a fork's code never runs with this
    // repository's credentials.
    if (isForkPull(pull, repo.repoFullName)) return { error: await say("fork") };
    const open = await prisma.agentRun.findFirst({
        where: { repoId, prNumber: number, state: { in: ["queued", "running"] } },
        select: { id: true }
    });
    if (open) return { error: await say("running") };

    const result = await dispatchRun({
        repo,
        trigger: "manual",
        // The person asked from Polaris, not by ticking a box on GitHub.
        prompt: `Review pull request #${number} in ${repo.repoFullName} as it stands now.`,
        mode: full ? "Review" : "IncrementalReview",
        issueNumber: number,
        prNumber: number,
        headSha: pull.head.sha,
        startedById: user.id
    });
    revalidatePath(`${CODE_REVIEW_PATH}/pulls`);
    return result.error
        ? { runId: result.runId, error: agentText(await getTranslations("agents"), result.error) }
        : { runId: result.runId };
}

export async function resolveThreadsAction(
    input: unknown
): Promise<{ resolved?: number; error?: string }> {
    const user = await requirePermission("agents.manage");
    const parsed = pullActionSchema.safeParse(input);
    if (!parsed.success) return { error: await say("request") };
    const repo = await prisma.agentRepo.findFirst({
        where: { id: parsed.data.repoId, ownerId: user.id },
        select: { repoFullName: true }
    });
    if (!repo) return { error: await say("notConnected") };
    const resolved = await resolveReviewThreads(repo.repoFullName, parsed.data.number);
    return resolved === null ? { error: await say("resolve") } : { resolved };
}

export async function pausePullAction(input: unknown): Promise<{ error?: string }> {
    const user = await requirePermission("agents.manage");
    const parsed = pullActionSchema.extend({ paused: z.boolean() }).safeParse(input);
    if (!parsed.success) return { error: await say("request") };
    const done = await setPullPaused(
        user.id,
        parsed.data.repoId,
        parsed.data.number,
        parsed.data.paused
    );
    return done ? {} : { error: await say("notConnected") };
}
