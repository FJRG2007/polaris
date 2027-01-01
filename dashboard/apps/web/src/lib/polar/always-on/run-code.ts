/**
 * One run of an agent whose engine is a coding tool: a Code session, started
 * through the same admission a scheduled task uses, carrying the agent's rules
 * where the tool asks. On a repository the session is left to finish on its own
 * (`lib/agents/session-finish.ts`): Polaris pushes, opens the pull request and
 * merges it when the agent is set to. The run stays open until that ends; what
 * the session asks is answered on its own screen. Server-only.
 */

import { prisma } from "@polaris/db";
import * as core from "@polaris/core";
import { notesPrompt } from "./memory";
import { codeModeFor } from "./shared";
import { runPrompt } from "./run-chat";
import { settleRun, type Outcome } from "./engine";
import { readGoal } from "@/lib/polar/goals";
import { turnOutcome } from "@/lib/agents/session-schedule-notices";
import { FINISH_MINUTES_MAX, type PolarFinish } from "@/lib/polar/finish";
import { rulesOf } from "@/lib/polar/agents/permissions";
import { alwaysOnDb, type AgentRecord, type RunRecord } from "./db";

/** A session that never reported its end is given up after this: longer than
 *  the day a session left to finish on its own may take. */
const CODE_RUN_MS = (FINISH_MINUTES_MAX + 120) * 60_000;

export function codePrompt(agent: AgentRecord, run: RunRecord, notes: string): string {
    return [
        agent.instructions,
        notes,
        runPrompt(agent, run),
        "Commit your work when it is done. Do not push, open a pull request or merge: that is done for you once you finish."
    ].join("\n\n");
}

/** Where a run stands, from its session; null while it goes on. */
export function codeRunOutcome(
    state: core.AgentSessionState,
    finish: PolarFinish | null,
    events: readonly { kind: string }[]
): Outcome | null {
    if (!finish) {
        const outcome = turnOutcome(state, events);
        return outcome && (outcome === "done" ? { ok: true } : { ok: false, error: "session" });
    }
    switch (finish.status) {
        case "saved":
        case "merged":
            return { ok: true };
        case "opened":
            // A pull request that was all that was asked for waits for a person.
            return finish.mode === "merge" ? null : { ok: true };
        case "closed":
            return { ok: false, error: "unfinished" };
        case "stopped":
            // Looked, and there was nothing to change: that is a run that worked.
            return finish.reason === "noChanges"
                ? { ok: true }
                : { ok: false, error: "unfinished" };
        case "working":
            return core.isSessionOver(state) ? { ok: false, error: "session" } : null;
    }
}

/** Why this person may not start agent work where the agent lives, or null.
 *  Asked on every run: a schedule outlives the access it was made with. */
async function refusalFor(
    userId: string,
    orgId: string | null
): Promise<"no_access" | "no_code" | null> {
    const [
        { actingUser },
        { polarAccessFor },
        { sessionCan },
        { orgAccess },
        { ORG_AGENTS_PERMISSION }
    ] = await Promise.all([
        import("@/lib/mcp/acting-user"),
        import("@/lib/polar/access"),
        import("@/lib/session"),
        import("@/lib/workspace-host"),
        import("@/lib/agents/shelf")
    ]);
    const user = await actingUser(userId);
    if (!user || !(await polarAccessFor(userId)).use) return "no_access";
    if (!(await sessionCan(user, "agents.manage"))) return "no_code";
    if (!orgId) return null;
    const access = await orgAccess(user, orgId);
    return access && core.hasOrgPermission(access.permissions, ORG_AGENTS_PERMISSION)
        ? null
        : "no_code";
}

export async function startCodeRun(agent: AgentRecord, run: RunRecord): Promise<Outcome | "later"> {
    const refused = await refusalFor(run.userId, agent.orgId);
    if (refused) return { ok: false, error: refused };
    const [queue, runtime, sessions] = await Promise.all([
        import("@/lib/agents/session-queue"),
        import("@/lib/agents/session-runtime"),
        import("@/lib/agents/session-service")
    ]);
    const owner = run.userId === agent.ownerId;
    const rules = rulesOf(agent.permission);
    // The repository and the account are the owner's; somebody else's run of a
    // shared agent gets neither.
    let repoId: string | null = null;
    if (owner && agent.codeRepoId) {
        const repo = await prisma.agentRepo.findFirst({
            where: { id: agent.codeRepoId, ownerId: run.userId, enabled: true },
            select: { id: true }
        });
        if (!repo) return { ok: false, error: "no_repo" };
        repoId = repo.id;
    }
    const prompt = codePrompt(agent, run, await notesPrompt(agent.id, run.userId));
    try {
        const admission = await queue.admitSession(
            {
                repoId,
                startedById: run.userId,
                title: agent.name.slice(0, 80),
                cli: agent.engine,
                command: null,
                place: "local",
                sharedHome: false,
                unattended: null,
                permissionMode: codeModeFor(agent.codeMode, rules),
                accountId:
                    owner && agent.account && agent.account !== "machine" ? agent.account : null,
                useMachineLogin: owner && agent.account === "machine",
                modelChoice: null,
                hostId: null,
                baseRef: "",
                taskId: null,
                enigma: null,
                agentPermission: rules,
                orgId: agent.orgId
            },
            prompt
        );
        await alwaysOnDb().polarAgentRun.updateMany({
            where: { id: run.id },
            data: { sessionId: admission.session.id }
        });
        // Before the first turn can end, so its end already knows what follows.
        if (repoId) {
            const { startFinish } = await import("@/lib/agents/session-finish");
            await startFinish(
                admission.session.id,
                agent.delivery === "merge" ? "merge" : "pull",
                [agent.instructions, runPrompt(agent, run)].join("\n\n")
            );
        }
        if (admission.startError) {
            return {
                ok: false,
                error: sessions.readableFailure(admission.startError, `an agent run ${run.id}`)
            };
        }
        if (admission.queuedAt === null) {
            void runtime.deliverFirstPrompt(admission.session.id, prompt).catch(() => undefined);
        }
        return "later";
    } catch (error) {
        const shown =
            error instanceof sessions.SessionRefusal
                ? error.message
                : sessions.readableFailure(error, `an agent run ${run.id}`);
        return { ok: false, error: shown };
    }
}

/** Close the runs whose session finished its turn or ended. */
export async function followCodeRuns(now = new Date()): Promise<void> {
    const running = await alwaysOnDb().polarAgentRun.findMany({
        where: { status: "running", leaseUntil: null, sessionId: { not: null } },
        orderBy: { startedAt: "asc" },
        take: 100
    });
    if (running.length === 0) return;
    for (const run of running) {
        const [session, events] = await Promise.all([
            prisma.agentSession.findUnique({
                where: { id: run.sessionId! },
                select: { state: true, goal: true, costUsd: true }
            }),
            prisma.agentSessionEvent.findMany({
                where: {
                    sessionId: run.sessionId!,
                    kind: { in: ["turn.end", "turn.failed"] },
                    createdAt: { gte: run.startedAt ?? run.createdAt }
                },
                select: { kind: true },
                take: 5
            })
        ]);
        const outcome = session
            ? codeRunOutcome(
                  session.state as core.AgentSessionState,
                  readGoal(session.goal)?.finish ?? null,
                  events
              )
            : { ok: false, error: "session" };
        // What the session has cost so far, so the agent's daily limit counts it
        // while it still works.
        const costUsd = session?.costUsd ?? 0;
        if (!outcome && costUsd > 0)
            await alwaysOnDb().polarAgentRun.updateMany({
                where: { id: run.id, status: "running" },
                data: { costUsd }
            });
        if (outcome) await settleRun(run.id, { ...outcome, costUsd }, now);
        else if (now.getTime() - (run.startedAt ?? run.createdAt).getTime() > CODE_RUN_MS) {
            await settleRun(run.id, { ok: false, error: "timeout", costUsd }, now);
        }
    }
}
