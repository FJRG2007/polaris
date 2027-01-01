"use server";

/** The Pull requests page's actions: a page of open pull requests, review one
 *  now, and pause or resume its automatic reviews. */

import { githubCredentialsForUser } from "@/lib/github-access";
import { z } from "zod";
import { prisma } from "@polaris/db";
import { revalidatePath } from "next/cache";
import { codeReviewRefusal } from "../access";
import { agentText, knownAgentText } from "@/lib/agents/words";
import { polarShelfOrg } from "@/lib/polar/shelf";
import { backgroundUser, requirePermission, sessionCan } from "@/lib/session";
import { getTranslations } from "@/lib/i18n/request";
import { dispatchRun } from "@/lib/agents/agent-dispatch";
import { CODE_REVIEW_PATH } from "@/lib/code-review/preferences";
import {
    isForkPull,
    listReviewPulls,
    pullActionSchema,
    pullsQuerySchema,
    readReviewPull,
    readReviewStates,
    resolveReviewThreads,
    setPullPaused,
    statesQuerySchema,
    type ReviewPullsPage,
    type ReviewState
} from "@/lib/code-review/pull-requests";

type PullsError =
    | "request"
    | "notConnected"
    | "unreachable"
    | "closed"
    | "fork"
    | "running"
    | "resolve"
    | "notStarted"
    | "failed";

async function say(key: PullsError): Promise<string> {
    const t = await getTranslations("polar");
    return t(`codeReview.pulls.errors.${key}`);
}

export async function listReviewPullsAction(
    input: unknown
): Promise<ReviewPullsPage | { error: string }> {
    const user = await requirePermission("agents.read");
    const refused = await codeReviewRefusal(user.id);
    if (refused) return { error: refused };
    const parsed = pullsQuerySchema.safeParse(input);
    if (!parsed.success) return { error: await say("request") };
    try {
        const page = await listReviewPulls(
            user.id,
            await polarShelfOrg(user),
            parsed.data,
            parsed.data.who === "anyone"
                ? []
                : (await githubCredentialsForUser(user.id)).map((each) => each.login));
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

/** Where the reviews of the listed pull requests stand now, without asking
 *  GitHub: what the page polls while one is queued or running. Read as a
 *  background caller, so an unattended tab still reaches the inactivity lock. */
export async function reviewStatesAction(
    input: unknown
): Promise<{ states: ReviewState[] } | { error: string }> {
    const user = await backgroundUser();
    if (!user || !(await sessionCan(user, "agents.read"))) return { error: await say("failed") };
    const refused = await codeReviewRefusal(user.id);
    if (refused) return { error: refused };
    const parsed = statesQuerySchema.safeParse(input);
    if (!parsed.success) return { error: await say("request") };
    const states = await readReviewStates(user.id, parsed.data.pulls);
    const t = await getTranslations("agents");
    return {
        states: states.map((state) =>
            state.run?.reason
                ? { ...state, run: { ...state.run, reason: agentText(t, state.run.reason) } }
                : state
        )
    };
}

export async function reviewPullAction(
    input: unknown
): Promise<{ runId?: string; error?: string }> {
    const user = await requirePermission("agents.manage");
    const refused = await codeReviewRefusal(user.id);
    if (refused) return { error: refused };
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
    const result = await dispatchRun({
        repo,
        trigger: "manual",
        // The person asked from Polaris, not by ticking a box on GitHub.
        prompt: `Review pull request #${number} in ${repo.repoFullName} as it stands now.`,
        mode: full ? "Review" : "IncrementalReview",
        issueNumber: number,
        prNumber: number,
        headSha: pull.head.sha,
        startedById: user.id,
        onePerPull: true
    });
    if (result.busy) return { error: await say("running") };
    revalidatePath(`${CODE_REVIEW_PATH}/pulls`);
    if (!result.error) return { runId: result.runId };
    const known = knownAgentText(await getTranslations("agents"), result.error);
    return { runId: result.runId, error: known ?? (await say("notStarted")) };
}

/** The head commit of one pull request as GitHub has it now: asked when a
 *  review finishes, so the row never calls an older head up to date. */
export async function pullHeadAction(input: unknown): Promise<{ headSha?: string; error?: string }> {
    const user = await requirePermission("agents.read");
    const refused = await codeReviewRefusal(user.id);
    if (refused) return { error: refused };
    const parsed = pullActionSchema.safeParse(input);
    if (!parsed.success) return { error: await say("request") };
    const repo = await prisma.agentRepo.findFirst({
        where: { id: parsed.data.repoId, ownerId: user.id },
        select: { repoFullName: true }
    });
    if (!repo) return { error: await say("notConnected") };
    const pull = await readReviewPull(repo.repoFullName, parsed.data.number);
    return pull ? { headSha: pull.head.sha } : { error: await say("unreachable") };
}

export async function resolveThreadsAction(
    input: unknown
): Promise<{ resolved?: number; total?: number; error?: string }> {
    const user = await requirePermission("agents.manage");
    const refused = await codeReviewRefusal(user.id);
    if (refused) return { error: refused };
    const parsed = pullActionSchema.safeParse(input);
    if (!parsed.success) return { error: await say("request") };
    const repo = await prisma.agentRepo.findFirst({
        where: { id: parsed.data.repoId, ownerId: user.id },
        select: { repoFullName: true }
    });
    if (!repo) return { error: await say("notConnected") };
    const done = await resolveReviewThreads(repo.repoFullName, parsed.data.number);
    return done ?? { error: await say("resolve") };
}

export async function pausePullAction(input: unknown): Promise<{ error?: string }> {
    const user = await requirePermission("agents.manage");
    const refused = await codeReviewRefusal(user.id);
    if (refused) return { error: refused };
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
