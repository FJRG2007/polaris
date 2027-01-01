/**
 * The record of what ran.
 *
 * A row is written before anything is dispatched, not when a run reports in. A
 * dispatch GitHub refuses, a workflow that never starts and a container that dies
 * on boot are all things somebody has to be able to see, and none of them would
 * write their own row.
 *
 * The run's callback token is minted here and returned exactly once, to the
 * caller that is about to hand it to the runtime. Only its hash is stored.
 */

import { notedRunLimit } from "@/lib/polar/compat/run-records";
import { prisma } from "@polaris/db";
import { coalescer } from "@/lib/coalesce";
import { generateToken, hashToken } from "@polaris/core/tokens";
import { parseGateSteps, type GateStepReport } from "@/lib/agents/agent-gate";
import { runKeyExpiry } from "@/lib/agents/run-deadline";
import { noticeRunFinished } from "@/lib/agents/agent-notices";
import {
    isTerminalRunState,
    type AgentExecution,
    type AgentRunState,
    type AgentTrigger
} from "@polaris/core";

/** How long a run may sit unfinished before the sweep gives up on it. Generous:
 *  the runtime's own ceiling is an hour by default and a queued job can wait for
 *  a free runner well beyond that. */
const RUN_STALE_MS = 6 * 60 * 60 * 1000;

/** The most of a pull request's title kept on its run. */
export const RUN_TITLE_MAX = 300;

export interface AgentRunView {
    id: string;
    repoId: string;
    repoFullName: string;
    trigger: AgentTrigger;
    execution: AgentExecution;
    state: AgentRunState;
    mode: string | null;
    model: string;
    issueNumber: number | null;
    prNumber: number | null;
    githubRunId: string | null;
    containerId: string | null;
    startedAt: Date | null;
    finishedAt: Date | null;
    tokensIn: number | null;
    tokensOut: number | null;
    error: string | null;
    /** The plan-limit reset a queued run waits for. */
    heldUntil: Date | null;
    /** What the Enigma quality gate reported, in the order it worked through the
     *  steps. Empty until a run reaches its push. */
    gateSteps: GateStepReport[];
    createdAt: Date;
}

interface RunRow {
    id: string;
    repoId: string;
    trigger: string;
    execution: string;
    state: string;
    mode: string | null;
    model: string;
    issueNumber: number | null;
    prNumber: number | null;
    githubRunId: string | null;
    containerId: string | null;
    startedAt: Date | null;
    finishedAt: Date | null;
    tokensIn: number | null;
    tokensOut: number | null;
    error: string | null;
    heldUntil: Date | null;
    gateSteps: string | null;
    createdAt: Date;
    repo: { repoFullName: string };
}

function toView(row: RunRow): AgentRunView {
    return {
        id: row.id,
        repoId: row.repoId,
        repoFullName: row.repo.repoFullName,
        trigger: row.trigger as AgentTrigger,
        execution: row.execution as AgentExecution,
        state: row.state as AgentRunState,
        mode: row.mode,
        model: row.model,
        issueNumber: row.issueNumber,
        prNumber: row.prNumber,
        githubRunId: row.githubRunId,
        containerId: row.containerId,
        startedAt: row.startedAt,
        finishedAt: row.finishedAt,
        tokensIn: row.tokensIn,
        tokensOut: row.tokensOut,
        error: row.error,
        heldUntil: row.state === "queued" ? row.heldUntil : null,
        gateSteps: parseGateSteps(row.gateSteps),
        createdAt: row.createdAt
    };
}

export async function getAgentRun(ownerId: string, runId: string): Promise<AgentRunView | null> {
    const row = await prisma.agentRun.findFirst({
        where: { id: runId, repo: { ownerId } },
        include: { repo: { select: { repoFullName: true } } }
    });
    return row ? toView(row) : null;
}

export interface CreateRunInput {
    /** The id to open it under, when what asks for it can ask twice. */
    id?: string | null;
    repoId: string;
    trigger: AgentTrigger;
    execution: AgentExecution;
    model: string;
    mode?: string | null;
    issueNumber?: number | null;
    prNumber?: number | null;
    /** The pull request's head commit at dispatch, when the caller knows it. */
    headSha?: string | null;
    startedById?: string | null;
    /** What the agent is being asked to do, kept so a retry on the next model in
     *  the fallback chain asks the same thing. */
    prompt?: string | null;
    /** What the issue or pull request is called, for the list of runs. */
    title?: string | null;
    /** The name of the stored key or sign-in the model is reached with. */
    accountName?: string | null;
    /** The operator's instructions from an automation step; null reads the
     *  repository's own rules. */
    instructions?: string | null;
    /** Which try this is on that chain, and the run it followed. */
    attempt?: number;
    parentRunId?: string | null;
    /** Unique among runs: a second run under the same key is refused. */
    dispatchKey?: string | null;
    /** Refuse with `RunOpenError` while this pull request has a run not yet ended. */
    onePerPull?: boolean;
}

/** The pull request already has a run queued or running. */
export class RunOpenError extends Error {}

/**
 * Open a run and mint the token it will authenticate its callbacks with.
 *
 * The raw token is returned here and nowhere else. Callers hand it straight to
 * whatever is about to run and never store it; what survives is the hash, so a
 * database dump cannot be replayed as a live run credential.
 *
 * Null when a run with the given `id` is already there.
 */
export async function createAgentRun(
    input: CreateRunInput
): Promise<{ id: string; token: string } | null> {
    const token = generateToken();
    const create = {
        data: {
            ...(input.id ? { id: input.id } : {}),
            repoId: input.repoId,
            trigger: input.trigger,
            execution: input.execution,
            model: input.model,
            mode: input.mode ?? null,
            issueNumber: input.issueNumber ?? null,
            prNumber: input.prNumber ?? null,
            headSha: input.headSha ?? null,
            startedById: input.startedById ?? null,
            prompt: input.prompt ?? null,
            title: input.title?.trim().slice(0, RUN_TITLE_MAX) || null,
            accountName: input.accountName ?? null,
            instructions: input.instructions ?? null,
            attempt: input.attempt ?? 1,
            parentRunId: input.parentRunId ?? null,
            dispatchKey: input.dispatchKey ?? null,
            tokenHash: hashToken(token),
            state: "queued"
        },
        select: { id: true }
    } as const;
    const { repoId, prNumber } = input;
    let row: { id: string };
    try {
        row =
            input.onePerPull && prNumber
                ? // The repository row is the lock: two requests for one pull request
                  // take turns, and the second sees the first one's run.
                  await prisma.$transaction(async (tx) => {
                      await tx.$queryRaw`SELECT "id" FROM "AgentRepo" WHERE "id" = ${repoId}::uuid FOR UPDATE`;
                      const open = await tx.agentRun.findFirst({
                          where: { repoId, prNumber, state: { in: ["queued", "running"] } },
                          select: { id: true }
                      });
                      if (open) throw new RunOpenError();
                      return tx.agentRun.create(create);
                  })
                : await prisma.agentRun.create(create);
    } catch (caught) {
        if (input.id && (caught as { code?: string } | null)?.code === "P2002") return null;
        throw caught;
    }
    if (input.prNumber) void reportStatus(row.id);
    return { id: row.id, token };
}

/**
 * Re-issue the token a run authenticates its later calls with, and return it.
 *
 * Called when a run asks for its context. The token minted at dispatch reaches
 * the container Polaris starts itself, but a GitHub-scheduled job has no safe
 * channel for one - a workflow input is readable by anybody who can see the
 * Actions tab. So the job proves itself with GitHub's OIDC assertion instead,
 * and collects its credential here, over TLS, in the reply.
 *
 * Rotating on every context fetch is deliberate: a run only asks once, so a
 * second fetch means either a retry, in which case the previous value was never
 * used, or something replaying the assertion, in which case the old token stops
 * working. A run that has ended stores none, so its token opens nothing.
 */
export async function issueRunToken(runId: string): Promise<string> {
    const token = generateToken();
    await prisma.agentRun.updateMany({
        where: { id: runId, state: { in: ["queued", "running"] } },
        data: { tokenHash: hashToken(token) }
    });
    return token;
}

/** Whether a run has not ended yet. */
export async function isRunOpen(runId: string): Promise<boolean> {
    return (
        (await prisma.agentRun.count({
            where: { id: runId, state: { in: ["queued", "running"] } }
        })) > 0
    );
}

/** Note that the run actually started, and where. */
export async function markRunStarted(
    runId: string,
    where: { githubRunId?: string; containerId?: string }
): Promise<void> {
    const { count } = await prisma.agentRun.updateMany({
        where: { id: runId, state: "queued" },
        data: {
            state: "running",
            startedAt: new Date(),
            ...(where.githubRunId ? { githubRunId: where.githubRunId } : {}),
            ...(where.containerId ? { containerId: where.containerId } : {})
        }
    });
    if (count > 0) void reportStatus(runId);
}

export interface FinishRunInput {
    state: Extract<AgentRunState, "succeeded" | "failed" | "cancelled">;
    error?: string | null;
    result?: string | null;
    tokensIn?: number | null;
    tokensOut?: number | null;
    /** Which classification the failure landed on, as a value. What decides
     *  whether the next model in the fallback chain is worth trying. */
    failureKind?: string | null;
}

/**
 * Close a run out.
 *
 * Guarded on the run not already being terminal, because three things can reach
 * this first and they race by design: the runtime reporting in, the
 * `workflow_run.completed` webhook, and the sweep below. Whichever arrives first
 * is the truth; a later one must not overwrite a real outcome with a guess.
 *
 * The token is cleared at the same time. Nothing legitimate calls back after a
 * run ends, and leaving it live would leave a credential lying around for as long
 * as the row exists.
 */
export async function finishAgentRun(runId: string, input: FinishRunInput): Promise<boolean> {
    // One a plan limit refused waits for the reset instead of failing.
    if (input.state === "failed") {
        const { holdRefusedRun } = await import("./limit-hold");
        const held = await holdRefusedRun(runId, input).catch((error: unknown) => {
            console.error(`[agent-runs] run ${runId}: could not hold it for the limit:`, error);
            return false;
        });
        if (held) {
            startNextServerRun();
            return false;
        }
    }
    // A run the gateway found no plan to spend keeps that reason: what closes
    // it later only knows it went quiet.
    const limited = input.state === "failed" && (await notedRunLimit(runId));
    const { count } = await prisma.agentRun.updateMany({
        where: { id: runId, state: { in: ["queued", "running"] } },
        data: {
            state: input.state,
            finishedAt: new Date(),
            tokenHash: null,
            ...(limited ? {} : { error: input.error ?? null }),
            result: input.result ?? null,
            // Left alone unless this call knows them: the runtime reports its
            // counts while it works, and the webhook that closes the run after
            // it knows none. Writing null here erased every run's spend, so the
            // usage limits summed nothing and never applied.
            ...(input.tokensIn === undefined ? {} : { tokensIn: input.tokensIn }),
            ...(input.tokensOut === undefined ? {} : { tokensOut: input.tokensOut }),
            failureKind: input.failureKind ?? null
        }
    });
    // Only the call that actually closed it tells anybody, so the three that race
    // here are one notice. A cancel is not news: somebody pressed it.
    if (count > 0 && input.state !== "cancelled") await noticeRunFinished(runId, input.state);
    // The rules check is written again once the run that could write checks is
    // over, so what it left behind is Polaris's own verdict.
    if (count > 0) void recheckRules(runId);
    if (count > 0) void reportStatus(runId);
    if (count > 0) startNextServerRun();
    return count > 0;
}

/** A server run that ended, or went back to waiting, frees its slot for the next
 *  one. Loaded here, not imported, because the slots close runs through
 *  `finishAgentRun`. */
function startNextServerRun(): void {
    void import("./server-run-slots")
        .then((slots) => slots.startWaitingServerRuns())
        .catch(() => undefined);
}

/** Say on the pull request where its review stands, in its comment and in the
 *  commit's checks. Loaded when needed, so what only opens and closes rows does
 *  not load GitHub with it. */
async function reportStatus(runId: string): Promise<void> {
    void import("./run-check")
        .then(({ reportRunCheck }) => reportRunCheck(runId))
        .catch((error: unknown) =>
            console.error(`[agent-runs] run ${runId}: could not report its check:`, error)
        );
    try {
        const { reportRunStatus } = await import("./run-status-comment");
        await reportRunStatus(runId);
    } catch (error) {
        console.error(`[agent-runs] run ${runId}: could not report its status:`, error);
    }
}

async function recheckRules(runId: string): Promise<void> {
    try {
        const run = await prisma.agentRun.findUnique({
            where: { id: runId },
            select: { prNumber: true, repo: { select: { repoFullName: true } } }
        });
        if (!run?.prNumber) return;
        const { enforcePull } = await import("@/lib/rules/enforce");
        await enforcePull(run.repo.repoFullName, run.prNumber);
    } catch (error) {
        console.error(`[rules] run ${runId}: could not check again:`, error);
    }
}

/**
 * Close out runs nothing ever reported back on.
 *
 * A run whose dispatch succeeded but whose job was canceled at the GitHub end,
 * or whose container was killed with the box, leaves a row that says "running"
 * for ever. Left alone that is worse than a failure: the screen shows work in
 * progress that stopped hours ago, and the run's callback token stays live.
 *
 * A server run counts from its start: one waiting for a slot is not stale.
 */
export async function sweepStaleRuns(): Promise<number> {
    const cutoff = new Date(Date.now() - RUN_STALE_MS);
    const stale = await prisma.agentRun.findMany({
        where: {
            state: { in: ["queued", "running"] },
            OR: [
                {
                    execution: { not: "server" },
                    createdAt: { lt: cutoff },
                    heldUntil: null,
                    OR: [{ startedAt: null }, { startedAt: { lt: cutoff } }]
                },
                { execution: "server", startedAt: { lt: cutoff } }
            ]
        },
        select: { id: true, execution: true },
        take: 500
    });
    let closed = 0;
    for (const run of stale) {
        if (run.execution === "server") {
            const executor = await import("./agent-server-executor");
            await executor.stopServerRun(run.id);
        }
        // One at a time and still guarded on the state: a run that reported in
        // between the read and this write keeps its real outcome, and only the
        // write that closed it tells anybody.
        const { count } = await prisma.agentRun.updateMany({
            where: { id: run.id, state: { in: ["queued", "running"] } },
            data: {
                state: "failed",
                finishedAt: new Date(),
                tokenHash: null,
                // i18n-ignore stored with the run and said in the reader's words by lib/agents/words.ts
                error: "The run stopped reporting and was closed out. Its logs, if any, are on the job it ran as."
            }
        });
        if (count === 0) continue;
        closed += 1;
        await noticeRunFinished(run.id, "failed");
        void reportStatus(run.id);
    }
    return closed;
}

/** How long a server run's container may have been up before a stopped one is
 *  taken as dead rather than still starting. */
const SERVER_RUN_GRACE_MS = 60 * 1000;

const closing = coalescer<number>();

/**
 * Close out server runs whose container stopped without reporting.
 *
 * The runtime reports its own end; one that dies on the way up (a refused
 * credential, a failed clone) never does, and its row said "running" for the
 * six hours `sweepStaleRuns` waits. The container is the truth for those: once
 * it has stopped, the run is over - closed `succeeded` when its log shows it
 * delivered a result (`finishedCleanly`), `failed` with the last error it
 * printed otherwise.
 *
 * A container still up once the run's model key has expired is hung: it is
 * stopped and closed the same way, so it cannot hold its slot. Calls that
 * overlap share one pass, or a second would find the container the first just
 * removed and close the run without its log.
 */
export function closeDeadServerRuns(): Promise<number> {
    return closing.run("server-runs", closeEndedRuns);
}

async function closeEndedRuns(): Promise<number> {
    const started = await prisma.agentRun.findMany({
        where: {
            state: { in: ["queued", "running"] },
            containerId: { not: null },
            startedAt: { lt: new Date(Date.now() - SERVER_RUN_GRACE_MS) }
        },
        select: { id: true, startedAt: true },
        take: 100
    });
    if (started.length === 0) return 0;
    const executor = await import("./agent-server-executor");
    let closed = 0;
    for (const run of started) {
        const container = await executor.serverRunState(run.id);
        if (container === null || !run.startedAt) continue;
        const hung = container === "running";
        if (hung && runKeyExpiry(run.startedAt).getTime() > Date.now()) continue;
        const log = await executor.serverRunLog(run.id);
        if (hung) await executor.stopServerRun(run.id);
        // Nothing reports a server run's end but its container: a GitHub job
        // has its workflow_run, this has only the log. A run that delivered
        // its result said so there, and closing it as failed put "Agent run
        // failed" on the bell under a review that was posted.
        // What the run said about its own failure while it worked: a clean end
        // does not undo it, and it names the cause better than a log line.
        const said = await prisma.agentRun.findUnique({
            where: { id: run.id },
            select: { error: true, failureKind: true }
        });
        const failed = Boolean(said?.error || said?.failureKind);
        if (executor.finishedCleanly(log) && !failed) {
            if (await finishAgentRun(run.id, { state: "succeeded" })) closed += 1;
            continue;
        }
        const cause = hung ? executor.markedErrorOf(log) : executor.lastErrorOf(log);
        // i18n-ignore stored with the run and said in the reader's words by lib/agents/words.ts
        const reported = `The run stopped before it reported: ${cause}`;
        // i18n-ignore stored with the run and said in the reader's words by lib/agents/words.ts
        const unexplained = hung
            ? "The run was still going past its time limit, so Polaris stopped it."
            : "The run stopped before it reported. Its log is on the run.";
        const finished = await finishAgentRun(run.id, {
            state: "failed",
            error: said?.error ?? (cause ? reported : unexplained),
            failureKind: said?.failureKind ?? null
        });
        if (!finished) continue;
        closed += 1;
        // A provider that refused the run is retried on the next model, and an
        // account out of credit stops starting runs, as for a workflow run.
        await import("./agent-fallback")
            .then(({ considerFallback }) => considerFallback(run.id))
            .catch((error: unknown) =>
                console.error(`[agent-runs] run ${run.id}: fallback dispatch failed:`, error)
            );
    }
    return closed;
}

/** Whether this run can still be canceled. */
export function isCancellable(state: AgentRunState): boolean {
    return !isTerminalRunState(state);
}
