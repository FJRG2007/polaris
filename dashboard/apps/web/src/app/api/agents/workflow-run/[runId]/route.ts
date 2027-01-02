/**
 * What a run reports about itself while it works.
 *
 * The runtime PATCHes this as it goes: the pull request and issue it created,
 * the model it actually ran on, and the tokens it spent. Polaris served no such
 * route, so every run logged `PATCH workflow-run: 404` and the token counts on
 * the runs screen stayed empty - the numbers an operator is paying their
 * provider for, never recorded.
 *
 * The id in the path is **GitHub's** run id, not Polaris's - the runtime knows
 * itself by `GITHUB_RUN_ID` and has no reason to learn a second identifier. So
 * the path is a claim to cross-check, and the authenticated caller is what
 * decides which row is written. Comparing the path against the Polaris run id
 * instead is a 404 on every call, which is what this route did when it was
 * first written.
 *
 * Everything is optional and anything unrecognized is dropped, because the
 * runtime sends what it has at the moment it has it and gains fields faster than
 * this does.
 */

import { z } from "zod";
import { prisma } from "@polaris/db";
import {
    githubRepoKey,
    recordFindings,
    reportedFindingsSchema
} from "@/lib/code-review/review-memory";
import { AGENT_RUN_MODES } from "@polaris/core";
import { authenticateRun } from "@/lib/agents/agent-auth";
import { isInstanceModel } from "@/lib/agents/repo-model";
import { parseReport } from "@/lib/agents/run-report";
import { PLAN_LIMIT_MESSAGE } from "@/lib/polar/provider-failure";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * What Polaris keeps.
 *
 * The runtime also sends GitHub node ids for the artifacts it made; those are
 * its own bookkeeping and Polaris links to the pull request by number instead,
 * so they are accepted and ignored rather than stored under a column that would
 * only ever be written.
 */
/** Long enough for the classified body with the provider's own message quoted
 *  under it; short enough that a run cannot write a novel into the row. */
const FAILURE_MAX = 4000;

const patchSchema = z.object({
    model: z.string().trim().max(120).optional(),
    inputTokens: z.number().int().min(0).max(2_000_000_000).optional(),
    outputTokens: z.number().int().min(0).max(2_000_000_000).optional(),
    // Which classification the failure landed on, as a value rather than as the
    // prose below - what decides whether the next model in the fallback chain is
    // tried. Kept as sent even when unrecognized: this Polaris does not have to
    // know every kind a newer runtime reports, and a stored value it cannot act
    // on is still the truth about what happened.
    failureKind: z.string().trim().min(1).max(40).optional(),
    // Why it failed, as the run itself explained it - the same words the job
    // summary and the pull request comment carry. It is markdown a person is
    // meant to read, so it is stored as sent and bounded rather than parsed.
    //
    // Trimmed to length rather than rejected for it: a body that ran long would
    // otherwise fail the whole request and take the token counts down with it,
    // which is a lot to lose over a verbose provider message.
    failure: z
        .string()
        .trim()
        .min(1)
        .max(200_000)
        .transform((body) => body.slice(0, FAILURE_MAX))
        .optional(),
    // What the run is doing and what its review found, as JSON, for the pull
    // request's status comment. Read by its own schema (`run-report.ts`).
    report: z.string().max(100_000).optional(),
    // The findings a review saw and posted, as JSON (`review-memory.ts`).
    reviewFindings: z.string().max(200_000).optional(),
    mode: z.enum(AGENT_RUN_MODES).optional().catch(undefined),
    headSha: z
        .string()
        .regex(/^[0-9a-f]{40,64}$/)
        .optional()
        .catch(undefined),
    headPr: z.number().int().positive().optional().catch(undefined)
});

export async function PATCH(
    request: Request,
    { params }: { params: Promise<{ runId: string }> }
): Promise<Response> {
    const { runId } = await params;

    const caller = await authenticateRun(request.headers);
    // i18n-ignore read by a machine, not shown to a person
    if (!caller) return Response.json({ error: "not a recognized run" }, { status: 401 });

    // Either identifier is accepted, and both have to be about the caller. A
    // path naming somebody else's job is refused rather than quietly writing to
    // the caller's own row, which would let a job report another's numbers.
    const row = await prisma.agentRun.findUnique({
        where: { id: caller.runId },
        select: {
            githubRunId: true,
            error: true,
            report: true,
            mode: true,
            prNumber: true,
            model: true,
            headSha: true,
            repo: { select: { ownerId: true, repoFullName: true } }
        }
    });
    // i18n-ignore read by a machine, not shown to a person
    if (!row) return Response.json({ error: "not that run" }, { status: 404 });
    if (runId !== caller.runId && runId !== row.githubRunId) {
        // i18n-ignore read by a machine, not shown to a person
        return Response.json({ error: "not that run" }, { status: 404 });
    }

    const parsed = patchSchema.safeParse(await request.json().catch(() => null));
    // A body this does not understand is not an error the run should act on: it
    // is a newer runtime sending a field this Polaris has no column for.
    if (!parsed.success) return Response.json({ ok: true });

    // Progress and the review arrive apart, so each is laid over what is there.
    const report = parsed.data.report
        ? { ...parseReport(row.report), ...parseReport(parsed.data.report) }
        : null;

    const data = {
        ...(report ? { report: JSON.stringify(report) } : {}),
        // A model this instance serves stays as it was stored. The runtime names
        // it by the endpoint it reached (`openai-compatible/...`), and a run put
        // back in the queue - after a plan's limit, say - reads its model from
        // this row: told the endpoint's name, it is no longer recognized as one
        // of this instance's models, gets no endpoint, and fails asking for
        // settings nobody can give it.
        ...(parsed.data.model && !isInstanceModel(row.model) ? { model: parsed.data.model } : {}),
        ...(parsed.data.inputTokens === undefined ? {} : { tokensIn: parsed.data.inputTokens }),
        ...(parsed.data.outputTokens === undefined ? {} : { tokensOut: parsed.data.outputTokens }),
        // The gateway's plan-limit reason says more than the run's own account.
        ...(parsed.data.failure && !row.error?.startsWith(PLAN_LIMIT_MESSAGE)
            ? { error: parsed.data.failure }
            : {}),
        ...(parsed.data.failureKind ? { failureKind: parsed.data.failureKind } : {}),
        // Only a run that was left to choose: a mode somebody asked for stands.
        ...(parsed.data.mode && !row.mode ? { mode: parsed.data.mode } : {}),
        // The commit actually read, when it was this run's own pull request.
        ...(parsed.data.headSha && row.prNumber && parsed.data.headPr === row.prNumber
            ? { headSha: parsed.data.headSha }
            : {})
    };
    // The caller's own row, never the path's: the path may legitimately carry
    // GitHub's id, which is not what this table is keyed on.
    if (Object.keys(data).length > 0) {
        await prisma.agentRun.updateMany({ where: { id: caller.runId }, data });
    }
    if (parsed.data.reviewFindings && row.repo)
        await keepFindings(row.repo, parsed.data.reviewFindings).catch((error: unknown) =>
            console.error(`[agent-runs] run ${caller.runId}: could not keep its findings:`, error)
        );
    const movedFrom = data.headSha && row.headSha !== data.headSha ? row.headSha : null;
    if (movedFrom) {
        void import("@/lib/agents/run-check")
            .then((check) => check.moveRunCheck(caller.runId, movedFrom))
            .catch(() => undefined);
    }
    if (report) {
        // Not awaited: the run does not wait on GitHub for its own report.
        void import("@/lib/agents/run-status-comment")
            .then((status) => status.reportRunStatus(caller.runId))
            .catch(() => undefined);
    }

    return Response.json({ ok: true }, { headers: { "cache-control": "no-store" } });
}

/** Store what a review said, so dismissals and totals outlive the run. */
async function keepFindings(
    repo: { ownerId: string; repoFullName: string },
    raw: string
): Promise<void> {
    let body: unknown;
    try {
        body = JSON.parse(raw);
    } catch {
        return;
    }
    const report = reportedFindingsSchema.safeParse(body);
    if (report.success)
        await recordFindings(repo.ownerId, githubRepoKey(repo.repoFullName), report.data);
}
