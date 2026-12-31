/**
 * A run does not start against a plan that said when its limit lifts.
 *
 * A held run is a `queued` row with `heldUntil`, so the database is the schedule
 * and a restart loses nothing: the server-run slots and the minute sweep start
 * it once the time passes, or as soon as an account can take it again. A run the
 * limit refused goes back to waiting instead of failing. "Try now" sets
 * `holdForced` and lifts the plan's cool-down, for a reset the provider granted.
 *
 * A past or unnamed reset holds nothing.
 *
 * Server-only apart from the pure readers.
 */

import { parseReport } from "@/lib/agents/run-report";
import { prisma } from "@polaris/db";
import { compatModelOf } from "@/lib/agents/repo-model";
import { limitOf } from "@/lib/agents/account-rotation";
import { forgetOutOfCredits, OUT_OF_CREDITS_REASON } from "@/lib/agents/out-of-credits";
import { startableRuns } from "@/lib/agents/run-startable";
import { isPlanProvider } from "@/lib/polar/chatgpt-plan/accounts";
import { forgetKeyLimit, limitedUntil } from "@/lib/polar/router/health";

/** How many times one run goes back to waiting before its refusal stands. */
export const HOLDS_MOST = 3;

/** As many held workflow runs as one sweep starts. */
const RELEASE_BATCH = 20;

/** As many waiting server runs as one pass brings up to date. */
const HOLD_BATCH = 100;

/** The gateway's wording (`polar/compat/errors.ts`). */
const NAMED_RESET = /limit (?:is )?reached, resets at (\d{4}-\d{2}-\d{2}T[\d:.]+Z)/i;

/** When the limit a failure names lifts, in epoch ms; null for any other
 *  failure and for a reset that is missing or past. Pure. */
export function limitResetOf(error: string | null | undefined, now = Date.now()): number | null {
    if (!error) return null;
    const named = NAMED_RESET.exec(error);
    const at = named ? Date.parse(named[1]!) : limitOf({ text: error }, now).resetAt;
    return at !== null && at > now ? at : null;
}

/**
 * Whether the run's accounts can be asked now: a time when every one of them is
 * out until then, "free" when one can be and Polaris can see them all, null when
 * it cannot tell.
 */
export type LiveLimit = number | "free" | null;

/** Until when a waiting run stays held, or null when it may start. Pure. */
export function nextHold(
    run: { heldUntil: number | null; holdForced: boolean },
    live: LiveLimit,
    sibling: number | null,
    now = Date.now()
): number | null {
    if (run.holdForced || live === "free") return null;
    const until = live ?? (run.heldUntil !== null && run.heldUntil > now ? run.heldUntil : sibling);
    return until !== null && until > now ? until : null;
}

/** The steps a run on an instance model would walk: the model on every account
 *  of the plan, as the gateway resolves a run's call (`compat/run.ts`). */
async function runSteps(ownerId: string, model: string) {
    const compat = compatModelOf(model);
    if (!compat) return null;
    const slash = compat.indexOf("/");
    const { resolvePolarModel } = await import("@/lib/polar/models");
    const resolved = await resolvePolarModel(
        ownerId,
        {
            kind: "language",
            provider: compat.slice(0, slash),
            model: compat.slice(slash + 1),
            intelligence: "balanced",
            payer: null
        },
        undefined,
        undefined,
        { exact: true, fallBack: false, planAccounts: true }
    );
    return typeof resolved === "string" ? null : (resolved.routed?.steps ?? null);
}

async function liveLimit(ownerId: string, model: string, now: number): Promise<LiveLimit> {
    try {
        const steps = await runSteps(ownerId, model);
        if (!steps?.length) return null;
        const limits = steps.map((step) => limitedUntil({ ...step, model: step.modelId }, now));
        if (limits.every((until): until is number => until !== null)) return Math.min(...limits);
        return steps.every((step) => step.keyId && isPlanProvider(step.provider)) ? "free" : null;
    } catch (error) {
        console.error("[agent-runs] could not read the plan's limit:", error);
        return null;
    }
}

interface WaitingRun {
    id: string;
    model: string;
    heldUntil: Date | null;
    holdForced: boolean;
    repo: { ownerId: string };
}

const WAITING_SELECT = {
    id: true,
    model: true,
    heldUntil: true,
    holdForced: true,
    repo: { select: { ownerId: true } }
} as const;

/** The reset another run of this owner and model was refused until. */
async function siblingHold(run: WaitingRun, now: number): Promise<number | null> {
    const row = await prisma.agentRun.findFirst({
        where: {
            id: { not: run.id },
            state: "queued",
            model: run.model,
            limitHolds: { gt: 0 },
            heldUntil: { gt: new Date(now) },
            repo: { ownerId: run.repo.ownerId }
        },
        orderBy: { heldUntil: "desc" },
        select: { heldUntil: true }
    });
    return row?.heldUntil?.getTime() ?? null;
}

/** Bring each waiting run's hold up to date. Answers the ones free to start. */
async function applyHolds<T extends WaitingRun>(runs: readonly T[], now: number): Promise<T[]> {
    const readings = new Map<string, Promise<LiveLimit>>();
    const free: T[] = [];
    for (const run of runs) {
        let live: LiveLimit = null;
        let sibling: number | null = null;
        if (!run.holdForced) {
            const key = `${run.repo.ownerId} ${run.model}`;
            const reading = readings.get(key) ?? liveLimit(run.repo.ownerId, run.model, now);
            readings.set(key, reading);
            live = await reading;
            if (live === null) sibling = await siblingHold(run, now);
        }
        const current = run.heldUntil?.getTime() ?? null;
        const until = nextHold(
            { heldUntil: current, holdForced: run.holdForced },
            live,
            sibling,
            now
        );
        if (until === null) free.push(run);
        if (until === null ? current === null : until === current) continue;
        const { count } = await prisma.agentRun.updateMany({
            where: { id: run.id, state: "queued", heldUntil: run.heldUntil },
            data: { heldUntil: until === null ? null : new Date(until) }
        });
        if (count > 0) reportHeld(run.id);
    }
    return free;
}

let reporting: Promise<void> = Promise.resolve();

/** Say on the pull request that the hold changed. Nobody waits for it: the slot
 *  pass must not stand still for GitHub. One at a time, since a plan's limit can
 *  move a whole queue at once. */
function reportHeld(runId: string): void {
    reporting = reporting
        .then(async () => {
            const { reportRunStatus } = await import("@/lib/agents/run-status-comment");
            const { reportRunCheck } = await import("@/lib/agents/run-check");
            await Promise.all([reportRunStatus(runId), reportRunCheck(runId)]);
        })
        .catch((error: unknown) => {
            console.error(`[agent-runs] run ${runId}: could not report its status:`, error);
        });
}

/**
 * Hold or release the server runs waiting for a slot, before any is claimed.
 * The ones still held are read apart from the rest, and a hold whose time has
 * passed comes first, so a long queue never keeps one from being lifted.
 */
export async function applyServerHolds(now = Date.now()): Promise<void> {
    const startable = await startableRuns({
        execution: "server",
        state: "queued",
        startedAt: null
    });
    const at = new Date(now);
    const [due, ahead] = await Promise.all([
        prisma.agentRun.findMany({
            where: { AND: [startable, { OR: [{ heldUntil: null }, { heldUntil: { lte: at } }] }] },
            orderBy: [{ heldUntil: { sort: "asc", nulls: "last" } }, { createdAt: "asc" }],
            take: HOLD_BATCH,
            select: WAITING_SELECT
        }),
        prisma.agentRun.findMany({
            where: { AND: [startable, { heldUntil: { gt: at } }] },
            orderBy: { heldUntil: "asc" },
            take: HOLD_BATCH,
            select: WAITING_SELECT
        })
    ]);
    await applyHolds([...due, ...ahead], now);
}

/** Whether a run just opened for GitHub to execute must wait, writing the hold. */
export async function holdNewWorkflowRun(runId: string, now = Date.now()): Promise<boolean> {
    try {
        const run = await prisma.agentRun.findUnique({
            where: { id: runId },
            select: WAITING_SELECT
        });
        if (!run) return false;
        return (await applyHolds([run], now)).length === 0;
    } catch (error) {
        console.error(`[agent-runs] run ${runId}: could not check the plan's limit:`, error);
        return false;
    }
}

/** Claim a held workflow run and dispatch it. False when it was no longer
 *  waiting. `startedAt` marks it dispatched, so the stale sweep counts from here
 *  rather than from when it was opened. */
async function dispatchHeld(runId: string, now: number, forced = false): Promise<boolean> {
    const { count } = await prisma.agentRun.updateMany({
        where: { id: runId, state: "queued", startedAt: null },
        data: {
            startedAt: new Date(now),
            heldUntil: null,
            error: null,
            ...(forced ? { holdForced: true } : {})
        }
    });
    if (count === 0) return false;
    const { redispatchRun } = await import("@/lib/agents/agent-dispatch");
    await redispatchRun(runId);
    return true;
}

/** Dispatch the held workflow runs that may start now. */
export async function releaseHeldWorkflowRuns(now = Date.now()): Promise<number> {
    const held = await prisma.agentRun.findMany({
        where: await startableRuns({
            execution: { not: "server" },
            state: "queued",
            startedAt: null,
            heldUntil: { not: null }
        }),
        orderBy: { heldUntil: "asc" },
        take: RELEASE_BATCH,
        select: WAITING_SELECT
    });
    let started = 0;
    for (const run of held) {
        if ((await applyHolds([run], now)).length === 0) continue;
        if (await dispatchHeld(run.id, now)) started += 1;
    }
    return started;
}

/**
 * Put a run the limit refused back to waiting until the reset, instead of
 * closing it as failed. False when there is nothing to wait for.
 */
export async function holdRefusedRun(
    runId: string,
    failure: { error?: string | null | undefined; failureKind?: string | null | undefined },
    now = Date.now()
): Promise<boolean> {
    const row = await prisma.agentRun.findFirst({
        where: { id: runId, state: { in: ["queued", "running"] } },
        select: {
            state: true,
            execution: true,
            error: true,
            attempt: true,
            limitHolds: true,
            heldUntil: true,
            report: true,
            repo: { select: { ownerId: true, repoFullName: true, model: true, enabled: true } }
        }
    });
    if (!row?.repo?.enabled) return false;
    // Already waiting: a second closer of the same attempt changes nothing.
    if (row.state === "queued" && row.heldUntil && row.heldUntil.getTime() > now) return true;
    // Its review is on the pull request already: again would post it twice.
    if (row.limitHolds >= HOLDS_MOST || parseReport(row.report).review) return false;
    const noted = limitResetOf(row.error, now);
    const reset = noted ?? limitResetOf(failure.error, now);
    if (reset === null) return false;
    if (row.execution === "server") {
        const { stopServerRun } = await import("@/lib/agents/agent-server-executor");
        await stopServerRun(runId);
    } else {
        // A workflow run with a usable model left in its fallback list takes that one.
        const { failureIsWorthRetrying } = await import("@polaris/core");
        if (failureIsWorthRetrying(failure.failureKind ?? null)) {
            const { nextFallback } = await import("@/lib/agents/agent-fallback");
            if ((await nextFallback(row.repo, row.attempt)).next) return false;
        }
    }
    const { count } = await prisma.agentRun.updateMany({
        where: { id: runId, state: row.state, limitHolds: row.limitHolds },
        data: {
            state: "queued",
            startedAt: null,
            finishedAt: null,
            containerId: null,
            githubRunId: null,
            tokenHash: null,
            failureKind: null,
            heldUntil: new Date(reset),
            holdForced: false,
            limitHolds: row.limitHolds + 1,
            error: noted !== null ? row.error : (failure.error ?? null)
        }
    });
    if (count > 0) reportHeld(runId);
    return true;
}

/** Take a plan's cool-down off these keys: the provider granted a reset. A
 *  refused key or an empty account stays as it is. */
export async function liftPlanLimit(keyIds: readonly string[]): Promise<void> {
    if (keyIds.length === 0) return;
    for (const id of keyIds) {
        forgetKeyLimit(id);
        forgetOutOfCredits(id);
    }
    await prisma.userModelKey.updateMany({
        where: { id: { in: [...keyIds] }, coolingReason: { in: ["rate", OUT_OF_CREDITS_REASON] } },
        data: { coolingUntil: null, coolingReason: null }
    });
}

/** What pressing Try now came to: "gone" when the run is no longer waiting. */
export type TryNowOutcome = "started" | "gone" | "disabled";

/** Start a waiting run now, ignoring its hold once and its owner's pause:
 *  somebody asked for this one. */
export async function tryRunNow(runId: string): Promise<TryNowOutcome> {
    const run = await prisma.agentRun.findFirst({
        where: { id: runId, state: "queued", heldUntil: { not: null } },
        select: { execution: true, model: true, repo: { select: { ownerId: true, enabled: true } } }
    });
    if (!run) return "gone";
    if (!run.repo.enabled) return "disabled";
    const steps = await runSteps(run.repo.ownerId, run.model).catch(() => null);
    await liftPlanLimit((steps ?? []).flatMap((step) => (step.keyId ? [step.keyId] : [])));
    if (run.execution !== "server")
        return (await dispatchHeld(runId, Date.now(), true)) ? "started" : "gone";
    const { count } = await prisma.agentRun.updateMany({
        where: { id: runId, state: "queued", startedAt: null },
        data: { holdForced: true, heldUntil: null }
    });
    if (count === 0) return "gone";
    const { startWaitingServerRuns } = await import("@/lib/agents/server-run-slots");
    await startWaitingServerRuns();
    return "started";
}
