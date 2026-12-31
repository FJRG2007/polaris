/**
 * What a run is told about the repository it is about to work in.
 *
 * The first call a run makes, and the one that decides everything after it: which
 * model, how hard it thinks, whether it may push, whether it may run a shell, and
 * which provider key it is handed.
 *
 * The runtime treats an unreachable control plane as "use your defaults", so a
 * refusal here has to be a status code it understands rather than a bare 500:
 *
 *   - 401 when the caller cannot be identified as a run at all.
 *   - 402 when this repository is not enabled, which stops the run rather than
 *     letting it proceed on defaults.
 *   - 404 when the caller is a run for a different repository than the path names.
 *
 * All three are definitive. Only a 5xx leaves the run's own state genuinely
 * unknown, and the runtime handles that by degrading rather than by guessing at
 * permissions.
 */

import { resolveRepoModel } from "@/lib/agents/repo-model-resolve";
import { prisma } from "@polaris/db";
import { appBaseUrl } from "@/lib/domain-service";
import { authenticateRun } from "@/lib/agents/agent-auth";
import { buildRunContext } from "@/lib/agents/agent-run-context";
import { runEndpointFor } from "@/lib/agents/run-model-key";
import { policyForRepo } from "@/lib/agents/agent-defaults-service";
import { reviewSettingsFor } from "@/lib/agents/review-gate";
import { repoRules } from "@/lib/rules/enforce";
import {
    DEFAULT_REVIEW,
    linkedRepoAccess,
    recipeInstructions,
    reviewInstructions,
    rulesInstructions
} from "@polaris/core";
import { issueRunToken, markRunStarted } from "@/lib/agents/agent-run-service";
import { lastReviewedSha } from "@/lib/agents/last-review";
import {
    NO_SELF_NOTES,
    dismissalsFor,
    githubRepoKey,
    guidanceInstructions
} from "@/lib/code-review/review-memory";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(
    request: Request,
    { params }: { params: Promise<{ owner: string; repo: string }> }
): Promise<Response> {
    const { owner, repo } = await params;
    const repoFullName = `${owner}/${repo}`;

    const caller = await authenticateRun(request.headers);
    // i18n-ignore read by a machine, not shown to a person
    if (!caller) return Response.json({ error: "not a recognized run" }, { status: 401 });

    // A run may only be told about the repository it belongs to. The path is the
    // caller's claim; the run row is the fact.
    if (caller.repoFullName.toLowerCase() !== repoFullName.toLowerCase()) {
        // i18n-ignore read by a machine, not shown to a person
        return Response.json({ error: "this run is not for that repository" }, { status: 404 });
    }

    const row = await prisma.agentRepo.findUnique({
        where: { id: caller.repoId },
        select: {
            enabled: true,
            model: true,
            effort: true,
            push: true,
            shell: true,
            repoFullName: true,
            ownerId: true,
            pullRequests: true,
            issues: true,
            gate: true,
            review: true,
            learnings: true
        }
    });
    if (!row?.enabled) {
        // i18n-ignore read by a machine, not shown to a person
        const error = "agent runs are not enabled for this repository";
        return Response.json({ reason: "commercial", error }, { status: 402 });
    }

    // The run row holds the mode and the model it was dispatched with; the
    // repository holds everything else. Reading the mode from the run is what
    // keeps a settings change mid-flight from redirecting a run already going.
    const run = await prisma.agentRun.findUnique({
        where: { id: caller.runId },
        select: {
            mode: true,
            model: true,
            trigger: true,
            prNumber: true,
            instructions: true,
            state: true,
            startedAt: true
        }
    });

    const [instructions, policy, apiUrl, review] = await Promise.all([
        // An automation step's own words, when it gave some; else the rules.
        run?.instructions != null
            ? run.instructions.trim()
            : instructionsFor(caller.repoId, run?.trigger ?? null, run?.mode ?? null),
        policyForRepo(row.ownerId, row),
        appBaseUrl(),
        // The run knows its repository, not its pull request's head, so a
        // branch-sourced file is read from the default branch here.
        reviewSettingsFor(row, { defaultBranch: null, head: null }).catch(() => DEFAULT_REVIEW)
    ]);

    // The extra layer: the rules check holds them whatever the run does with
    // them, so a list that does not read only leaves them out here.
    const rules = rulesInstructions((await repoRules(row.repoFullName).catch(() => null)) ?? []);

    // Asking for its context is the first thing a run does, so it is also the
    // moment the run stopped being queued. A workflow that never boots therefore
    // stays visibly queued rather than claiming to have started.
    //
    // Recording GitHub's own run id here is what lets the `workflow_run` webhook
    // close this row out later: that webhook knows GitHub's id and nothing else,
    // so a run that never records it can only ever be closed by the stale sweep.
    await markRunStarted(
        caller.runId,
        caller.githubRunId ? { githubRunId: caller.githubRunId } : {}
    );

    // A model only this instance reaches (a plan, a computer, a server) is not
    // handed a sign-in: the run calls this instance's model API with its own key.
    const endpoint = run
        ? await runEndpointFor({
              ownerId: row.ownerId,
              storedModel: run.model,
              runId: caller.runId,
              startedAt: run.state === "queued" || !run.startedAt ? new Date() : run.startedAt,
              apiUrl: apiUrl ?? ""
          })
        : null;

    // What the reviews of this repository remember. A memory that cannot be read
    // leaves the review to run without it rather than failing the run.
    const repoKey = githubRepoKey(row.repoFullName);
    const [guided, dismissals, since] = await Promise.all([
        guidanceInstructions(row.ownerId, repoKey).catch(() => ""),
        dismissalsFor(row.ownerId, repoKey).catch(() => ({ dismissed: [], allowed: [] })),
        run?.mode === "IncrementalReview" && run.prNumber
            ? lastReviewedSha(caller.repoId, run.prNumber, caller.runId).catch(() => null)
            : null
    ]);
    const reviewing = run?.mode === "Review" || run?.mode === "IncrementalReview";

    const context = await buildRunContext({
        reviewScope: reviewing ? { full: run.mode === "Review" || !since, since } : null,
        dismissals,
        endpoint,
        ownerId: row.ownerId,
        // Issued here rather than read back off the request. The caller may have
        // authenticated with an OIDC assertion, which is not a credential this
        // instance can accept on later calls, so the run collects a real one in
        // the reply.
        runToken: await issueRunToken(caller.runId),
        model: run?.model ?? (await resolveRepoModel(row.ownerId, row.model)),
        effort: row.effort,
        // A security scan reads; it never pushes.
        push: run?.mode === "SecurityAudit" ? "disabled" : row.push,
        shell: row.shell,
        instructions: [instructions, rules].filter(Boolean).join("\n\n"),
        mode: run?.mode ?? null,
        gate: policy.gate,
        runId: caller.runId,
        apiUrl: (apiUrl ?? "").replace(/\/+$/, ""),
        // The operator's own words where there are any, and what started the run
        // otherwise. Never text from an issue or a comment: this reaches the
        // gate's review pass as the standard the diff is judged against.
        intent: instructions || `A ${run?.trigger ?? "manual"} agent run on ${row.repoFullName}.`,
        reviewGuide: [reviewInstructions(review), rules, guided, NO_SELF_NOTES]
            .filter(Boolean)
            .join("\n\n"),
        recipes: recipeInstructions(review),
        learnings: row.learnings,
        xrepo: linkedRepoAccess(row.repoFullName, review.linkedRepos),
        verifyFindings: review.verifyFindings
    });

    return Response.json(context, { headers: { "cache-control": "no-store" } });
}

/**
 * The operator's standing guidance for this run.
 *
 * Taken from the automations on the repository rather than from a free-form field
 * so it is the same text the operator sees against the rule that fired. Only
 * enabled automations contribute; an operator who turned a rule off does not
 * expect its wording to keep reaching the agent.
 */
async function instructionsFor(
    repoId: string,
    trigger: string | null,
    mode: string | null
): Promise<string> {
    const rows = await prisma.agentAutomation.findMany({
        where: {
            repoId,
            enabled: true,
            // Scoped to the rule that actually fired. Without this a ci.failed
            // rule s prose reaches a manual run and a pr.opened rule s reaches a
            // mention, which is not what the operator wrote it against.
            ...(trigger ? { trigger } : {}),
            ...(mode ? { mode } : {})
        },
        select: { instructions: true },
        orderBy: { createdAt: "asc" }
    });
    return rows
        .map((row) => row.instructions.trim())
        .filter(Boolean)
        .join("\n\n");
}
