/**
 * One run of an agent whose engine is a coding tool: a Code session, started
 * through the same admission a scheduled task uses, carrying the agent's rules
 * where the tool asks. The run stays open while the session works; what the
 * session asks is answered on its own screen. Server-only.
 */

import { prisma } from "@polaris/db";
import * as core from "@polaris/core";
import { notesPrompt } from "./memory";
import { codeModeFor } from "./shared";
import { runPrompt } from "./run-chat";
import { settleRun, type Outcome } from "./engine";
import { rulesOf } from "@/lib/polar/agents/permissions";
import { alwaysOnDb, type AgentRecord, type RunRecord } from "./db";

/** A session that never reported the end of a turn is given up after this. */
const CODE_RUN_MS = 12 * 3_600_000;

export function codePrompt(agent: AgentRecord, run: RunRecord, notes: string): string {
    const delivery =
        agent.delivery === "merge"
            ? "When the work is done and its checks pass, open a pull request and merge it."
            : "When the work is done, open a pull request. Do not merge it.";
    return [agent.instructions, notes, runPrompt(agent, run), delivery].join("\n\n");
}

export async function startCodeRun(agent: AgentRecord, run: RunRecord): Promise<Outcome | "later"> {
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
                accountId: owner && agent.account && agent.account !== "machine" ? agent.account : null,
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
        await alwaysOnDb().polarAgentRun.updateMany({ where: { id: run.id }, data: { sessionId: admission.session.id } });
        if (admission.startError) {
            return { ok: false, error: sessions.readableFailure(admission.startError, `an agent run ${run.id}`) };
        }
        if (admission.queuedAt === null) {
            void runtime.deliverFirstPrompt(admission.session.id, prompt).catch(() => undefined);
        }
        return "later";
    } catch (error) {
        const shown =
            error instanceof sessions.SessionRefusal ? error.message : sessions.readableFailure(error, `an agent run ${run.id}`);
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
    const { turnOutcome } = await import("@/lib/agents/session-schedule-notices");
    for (const run of running) {
        const [session, events] = await Promise.all([
            prisma.agentSession.findUnique({ where: { id: run.sessionId! }, select: { state: true } }),
            prisma.agentSessionEvent.findMany({
                where: { sessionId: run.sessionId!, kind: { in: ["turn.end", "turn.failed"] }, createdAt: { gte: run.startedAt ?? run.createdAt } },
                select: { kind: true },
                take: 5
            })
        ]);
        const outcome = session ? turnOutcome(session.state as core.AgentSessionState, events) : "failed";
        if (outcome) await settleRun(run.id, { ok: outcome === "done", error: outcome === "done" ? undefined : "session" }, now);
        else if (now.getTime() - (run.startedAt ?? run.createdAt).getTime() > CODE_RUN_MS) {
            await settleRun(run.id, { ok: false, error: "timeout" }, now);
        }
    }
}
