/**
 * Orchestration runs: a coordinator session plans, worker sessions each take
 * one task, and the graph decides what starts when.
 *
 * The rules are `orchestration-plan`; this applies them to the database and
 * turns a dispatch into a session through the same admission every other start
 * goes through (`session-queue.admitSession`), so a run can never start past the
 * ceilings a person is held to - a dispatch over them queues like any session.
 *
 * Advancing a run is idempotent. A task moves from `ready` to `dispatched` with a
 * conditional update, so the timer and a worker's report arriving together
 * dispatch it once.
 */

import { prisma } from "@polaris/db";
import * as core from "@polaris/core";
import * as queue from "@/lib/agents/session-queue";
import * as plan from "@/lib/agents/orchestration-plan";
import * as runtime from "@/lib/agents/session-runtime";
import * as sessions from "@/lib/agents/session-service";
import * as roles from "@/lib/agents/agent-roles";
import * as taskItems from "@/lib/agents/task-items";
import * as itemRules from "@/lib/agents/task-item-status";
import { startModel } from "@/lib/agents/session-api";
import { readGoal } from "@/lib/polar/goals";
import { readFinishMode, type FinishMode } from "@/lib/polar/finish";

/** A refusal whose sentence is meant for whoever asked. */
export class OrchestrationRefusal extends Error {}

export interface RunInput {
    readonly ownerId: string;
    readonly objective: string;
    readonly repoId: string;
    readonly baseRef: string;
    readonly cli: string;
    /** Start a coordinator session to plan it. Off for a run planned by hand. */
    readonly coordinator: boolean;
    /** The Tasks list its workers are written into as items. Absent: none. */
    readonly taskListId?: string | null;
    /** Tasks items the run is started on: its plan, each followed by the
     *  worker that takes it. Linked before the coordinator starts. */
    readonly planItemIds?: readonly string[];
    /** The coordinator's model as the person picked it, already resolved.
     *  Absent or null: the repository's coordinator default. */
    readonly coordinatorModel?: core.SessionModelChoice | null;
    /** What each worker does with its work once done. Absent: it waits. */
    readonly finish?: FinishMode | null;
}

export interface TaskInput {
    readonly title: string;
    readonly spec: string;
    readonly dependsOn: readonly string[];
    readonly cli: string | null;
    readonly gateQuestion: string | null;
    /** Which repository role default it starts on. Absent is a worker. */
    readonly role?: "worker" | "reviewer";
    /** provider/model; absent or null is the role's default. */
    readonly model?: string | null;
    /** The caller's own key: a second add with the same one in the same run
     *  answers the task the first made instead of adding another. */
    readonly clientKey?: string | null;
    /** One of the run's plan items this task takes, when it names one. */
    readonly itemId?: string | null;
}

const TASK_SELECT = {
    id: true,
    title: true,
    spec: true,
    status: true,
    blockedBy: true,
    dependsOn: true,
    depth: true,
    cli: true,
    role: true,
    model: true,
    sessionId: true,
    attempts: true,
    outcome: true,
    result: true,
    groupId: true,
    chosen: true,
    gateQuestion: true,
    gateResolution: true,
    createdAt: true,
    finishedAt: true
} as const;

function asPlanTask(row: {
    id: string;
    status: string;
    blockedBy: string | null;
    dependsOn: string[];
    depth: number;
    gateQuestion: string | null;
    gateResolution: string | null;
    createdAt: Date;
}): plan.PlanTask {
    return {
        id: row.id,
        status: row.status as plan.TaskStatus,
        blockedBy: (row.blockedBy as plan.BlockedBy | null) ?? null,
        dependsOn: row.dependsOn,
        depth: row.depth,
        gateQuestion: row.gateQuestion,
        gateResolution: row.gateResolution,
        createdAt: row.createdAt
    };
}

function sessionInput(
    run: { ownerId: string; repoId: string; baseRef: string; cli: string },
    title: string,
    cli: string | null,
    modelChoice: core.SessionModelChoice | null = null
): sessions.SessionCreateInput {
    return {
        modelChoice,
        repoId: run.repoId,
        startedById: run.ownerId,
        title: title.slice(0, 80),
        cli: cli ?? run.cli,
        command: null,
        // A dispatched worker runs where a session started by a model runs: in a
        // container on the Polaris box, with whichever credential resolves. A
        // graph is not the moment to choose somebody's server for them.
        place: "local",
        sharedHome: false,
        unattended: null,
        accountId: null,
        useMachineLogin: false,
        hostId: null,
        baseRef: run.baseRef,
        taskId: null,
        enigma: null
    };
}

/** Create a run, and its coordinator when asked for one. */
export async function createRun(input: RunInput): Promise<{ id: string }> {
    const active = await prisma.agentOrchestrationRun.count({
        where: { ownerId: input.ownerId, status: "active" }
    });
    if (active >= plan.RUN_BOUNDS.maxActiveRuns) {
        throw new OrchestrationRefusal(
            `You already have ${active} runs going, which is as many as one account may have at once. Finish or cancel one first.`
        );
    }
    const run = await prisma.agentOrchestrationRun.create({
        data: {
            ownerId: input.ownerId,
            objective: input.objective,
            repoId: input.repoId,
            baseRef: input.baseRef,
            cli: input.cli,
            maxTasks: plan.RUN_BOUNDS.maxTasks,
            maxDepth: plan.RUN_BOUNDS.maxDepth,
            maxConcurrent: plan.RUN_BOUNDS.maxConcurrent,
            taskListId: input.taskListId ?? null,
            finish: input.finish ?? null
        }
    });
    for (const itemId of input.planItemIds ?? []) {
        await taskItems
            .linkItem({ ownerId: run.ownerId, itemId, runId: run.id })
            .catch((error) => console.error("[orchestration] could not link a plan item", error));
    }
    if (input.coordinator) {
        // The coordinator runs on the agent the person picked, and on the model
        // the repository keeps for its coordinator when that is the same agent.
        const coordinator = roles.pickRoleAgent(await repoRoles(run.repoId), "coordinator", { agent: run.cli });
        const modelChoice =
            input.coordinatorModel ??
            (coordinator.model
                ? await startModel(run.ownerId, coordinator.agent, coordinator.model).catch(() => null)
                : null);
        const admission = await queue.admitSession(
            sessionInput(run, `Coordinate: ${input.objective}`, null, modelChoice),
            plan.coordinatorPreamble(run)
        );
        await prisma.agentOrchestrationRun.update({
            where: { id: run.id },
            data: { coordinatorSessionId: admission.session.id }
        });
        if (admission.queuedAt === null && !admission.startError) {
            void runtime
                .deliverFirstPrompt(admission.session.id, plan.coordinatorPreamble(run))
                .catch(() => undefined);
        }
    }
    return { id: run.id };
}

/** Add tasks to a run, all or none. A fan-out is several tasks sharing a group. */
export async function addTasks(
    runId: string,
    inputs: readonly TaskInput[],
    groupId: string | null = null
): Promise<string[]> {
    const { ids, owner } = await prisma.$transaction(async (tx) => {
        await tx.$executeRawUnsafe(
            "SELECT pg_advisory_xact_lock(hashtext($1))",
            `polaris.agents.orchestration:${runId}`
        );
        const run = await tx.agentOrchestrationRun.findUnique({
            where: { id: runId },
            select: { status: true, maxTasks: true, maxDepth: true, ownerId: true, taskListId: true }
        });
        if (!run || run.status !== "active") {
            throw new OrchestrationRefusal("That run is not going any more.");
        }
        const tasks = await tx.agentOrchestrationTask.findMany({
            where: { runId },
            select: { id: true, depth: true }
        });
        const created: string[] = [];
        for (const input of inputs) {
            if (input.clientKey) {
                // Held under the run's lock, so two retries of one spawn arriving
                // together still make one task; the unique index backs it.
                const existing = await tx.agentOrchestrationTask.findFirst({
                    where: { runId, clientKey: input.clientKey },
                    select: { id: true }
                });
                if (existing) {
                    created.push(existing.id);
                    continue;
                }
            }
            const placed = plan.placeNewTask(run, tasks, input.dependsOn);
            if ("error" in placed) throw new OrchestrationRefusal(placed.error);
            const row = await tx.agentOrchestrationTask.create({
                data: {
                    runId,
                    title: input.title,
                    spec: input.spec,
                    dependsOn: [...input.dependsOn],
                    depth: placed.depth,
                    cli: input.cli,
                    role: input.role ?? "worker",
                    model: input.model || null,
                    clientKey: input.clientKey || null,
                    gateQuestion: input.gateQuestion,
                    groupId
                },
                select: { id: true }
            });
            created.push(row.id);
            tasks.push({ id: row.id, depth: placed.depth });
        }
        return { ids: created, owner: { ownerId: run.ownerId, taskListId: run.taskListId } };
    });
    // Variants of one piece of work share whatever item it has; only a task of
    // its own is written into Tasks.
    if (groupId === null) await writeItems({ id: runId, ...owner }, ids, inputs);
    await advanceRun(runId);
    return ids;
}

/** Give new tasks their Tasks items (`task-items.ts`). Never fails the add. */
async function writeItems(
    run: { id: string; ownerId: string; taskListId: string | null },
    ids: readonly string[],
    inputs: readonly TaskInput[]
): Promise<void> {
    // A run that was never started from Tasks has neither a list nor a plan:
    // only a task that names an item can need the second read.
    if (!run.taskListId && !inputs.some((input) => input.itemId)) return;
    try {
        const hasPlan = await prisma.taskAgentLink.count({ where: { runId: run.id } });
        if (!run.taskListId && hasPlan === 0) return;
        await taskItems.writeRunItems(
            run,
            ids.map((id, index) => ({
                id,
                title: inputs[index]?.title ?? "",
                spec: inputs[index]?.spec ?? "",
                itemId: inputs[index]?.itemId ?? null
            }))
        );
    } catch (error) {
        console.error("[orchestration] could not write a run's Tasks items", error);
    }
}

/**
 * Run one task on several agents at once, to compare what each made of it and
 * keep one (`chooseVariant`). The variants share a group and are otherwise
 * ordinary tasks, so each is its own session on its own branch.
 */
export async function fanOut(
    runId: string,
    input: Omit<TaskInput, "cli">,
    clis: readonly string[]
): Promise<string[]> {
    const distinct = [...new Set(clis)];
    if (distinct.length < 2 || distinct.length > plan.RUN_BOUNDS.maxVariants) {
        throw new OrchestrationRefusal(
            `Pick between 2 and ${plan.RUN_BOUNDS.maxVariants} agents to compare.`
        );
    }
    return addTasks(
        runId,
        distinct.map((cli) => ({ ...input, title: `${input.title} (${cli})`, cli })),
        crypto.randomUUID()
    );
}

/**
 * Move a run on: settle tasks whose session ended without reporting, apply the
 * graph, dispatch what may start, and finish the run when nothing is left.
 */
export async function advanceRun(runId: string): Promise<void> {
    const run = await prisma.agentOrchestrationRun.findUnique({ where: { id: runId } });
    if (!run || run.status !== "active") return;
    let tasks = await prisma.agentOrchestrationTask.findMany({
        where: { runId },
        select: TASK_SELECT,
        orderBy: { createdAt: "asc" }
    });

    // A worker whose session ended without saying it was done did not finish.
    const dispatched = tasks.filter((task) => task.status === "dispatched" && task.sessionId);
    if (dispatched.length > 0) {
        const states = await prisma.agentSession.findMany({
            where: { id: { in: dispatched.map((task) => task.sessionId!) } },
            select: { id: true, state: true, goal: true }
        });
        const finishOf = (row: { goal: unknown }) => readGoal(row.goal)?.finish ?? null;
        const over = new Set(
            states
                .filter((row) => core.isSessionOver(row.state as core.AgentSessionState))
                // A machine that ended under work left on its own is started again.
                .filter((row) => row.state !== "failed" || finishOf(row)?.status !== "working")
                .map((row) => row.id)
        );
        // Work that reached its end on its own is done, whether or not the
        // agent said so: a run never waits on words nobody will add.
        const shipped = new Map(
            states.flatMap((row) => {
                const finish = finishOf(row);
                const ended =
                    finish &&
                    finish.status !== "working" &&
                    // What waits on this work needs it in the base branch.
                    !(finish.mode === "merge" && finish.status === "opened");
                return ended ? [[row.id, finish] as const] : [];
            })
        );
        for (const task of dispatched) {
            const end = shipped.get(task.sessionId!);
            if (end) {
                const failed = end.status === "stopped" || end.status === "closed";
                await prisma.agentOrchestrationTask.updateMany({
                    where: { id: task.id, status: "dispatched", sessionId: task.sessionId },
                    data: {
                        status: failed ? "failed" : "completed",
                        outcome: failed ? "failed" : "succeeded",
                        result: end.number ? `Pull request #${end.number}.` : "On its branch.",
                        finishedAt: new Date()
                    }
                });
                continue;
            }
            if (!over.has(task.sessionId!)) continue;
            await prisma.agentOrchestrationTask.updateMany({
                where: { id: task.id, status: "dispatched", sessionId: task.sessionId },
                data: {
                    status: "failed",
                    outcome: "failed",
                    result: "The session ended before it reported.",
                    finishedAt: new Date()
                }
            });
        }
    }

    for (const change of plan.resolveStatuses(tasks.map(asPlanTask))) {
        await prisma.agentOrchestrationTask.updateMany({
            where: { id: change.id, status: { in: ["pending", "ready", "blocked"] } },
            data: {
                status: change.status,
                blockedBy: change.blockedBy,
                ...(change.outcome
                    ? { outcome: change.outcome, result: "Rejected at its gate.", finishedAt: new Date() }
                    : {})
            }
        });
    }

    tasks = await prisma.agentOrchestrationTask.findMany({
        where: { runId },
        select: TASK_SELECT,
        orderBy: { createdAt: "asc" }
    });
    for (const id of plan.toDispatch(tasks, run.maxConcurrent)) {
        await dispatchTask(run, tasks.find((task) => task.id === id)!);
    }

    const coordinatorAlive = run.coordinatorSessionId
        ? await prisma.agentSession.count({
              where: { id: run.coordinatorSessionId, state: { notIn: ["stopped", "failed"] } }
          })
        : 0;
    const latest = await prisma.agentOrchestrationTask.findMany({
        where: { runId },
        select: { status: true, blockedBy: true }
    });
    if (
        coordinatorAlive === 0 &&
        plan.runIsDone(latest.map((task) => ({ status: task.status as plan.TaskStatus, blockedBy: task.blockedBy as plan.BlockedBy | null })))
    ) {
        await prisma.agentOrchestrationRun.updateMany({
            where: { id: runId, status: "active" },
            data: { status: "completed", finishedAt: new Date() }
        });
    }
}

async function dispatchTask(
    run: {
        id: string;
        ownerId: string;
        repoId: string;
        baseRef: string;
        cli: string;
        finish?: string | null;
    },
    task: { id: string; title: string; spec: string; cli: string | null; role: string; model: string | null }
): Promise<void> {
    const claimed = await prisma.agentOrchestrationTask.updateMany({
        where: { id: task.id, status: "ready" },
        data: { status: "dispatched", attempts: { increment: 1 } }
    });
    if (claimed.count !== 1) return;
    const prompt = plan.workerPreamble(task);
    try {
        const role = task.role === "reviewer" ? "reviewer" : "worker";
        const saved = (await repoRoles(run.repoId))[role];
        // What the task asked for, then the repository's role default, then
        // the run's own agent - which is what every task before roles ran on.
        const cli = task.cli ?? saved?.agent ?? run.cli;
        const model = task.model ?? (saved && saved.agent === cli ? saved.model : "");
        // Checked again here rather than trusted from the spawn: what a person
        // may start a model on can have changed while the task waited.
        const modelChoice = model ? await startModel(run.ownerId, cli, model) : null;
        const admission = await queue.admitSession(sessionInput(run, task.title, cli, modelChoice), prompt);
        await prisma.agentOrchestrationTask.update({
            where: { id: task.id },
            data: { sessionId: admission.session.id }
        });
        // A reviewer reads a pull request that is not its own: it is sent none
        // of its failing checks or review comments (AO's `--review`).
        if (role === "reviewer") await sessions.setAutoFeedback(admission.session.id, false);
        const finish = role === "worker" ? readFinishMode(run.finish) : null;
        if (finish) {
            const { startFinish } = await import("@/lib/agents/session-finish");
            await startFinish(admission.session.id, finish, task.spec || task.title);
        }
        if (admission.queuedAt === null && !admission.startError) {
            void runtime.deliverFirstPrompt(admission.session.id, prompt).catch(() => undefined);
        }
    } catch (error) {
        await prisma.agentOrchestrationTask.update({
            where: { id: task.id },
            data: {
                status: "failed",
                outcome: "failed",
                result:
                    error instanceof sessions.SessionRefusal
                        ? error.message
                        : "Polaris could not start a session for it.",
                finishedAt: new Date()
            }
        });
    }
}

/** Every active run, moved on. For the timer. */
export async function advanceActiveRuns(): Promise<number> {
    const runs = await prisma.agentOrchestrationRun.findMany({
        where: { status: "active" },
        select: { id: true },
        orderBy: { updatedAt: "asc" },
        take: 200
    });
    for (const run of runs) await advanceRun(run.id).catch(() => undefined);
    return runs.length;
}

/** What a session is to orchestration: the runs it coordinates and the task it
 *  works on. The MCP endpoint narrows a session's scopes on this. */
export async function sessionRole(
    sessionId: string
): Promise<{ coordinates: boolean; works: boolean }> {
    const [coordinates, works] = await Promise.all([
        prisma.agentOrchestrationRun.count({
            where: { coordinatorSessionId: sessionId, status: "active" }
        }),
        prisma.agentOrchestrationTask.count({
            where: { sessionId, status: "dispatched" }
        })
    ]);
    return { coordinates: coordinates > 0, works: works > 0 };
}

/** The run a caller may coordinate: the one its session coordinates, or, for a
 *  person's own key, a run of theirs named by id. */
export async function runForCoordinator(caller: {
    userId: string;
    sessionId?: string;
    runId?: string;
}): Promise<{ id: string; ownerId: string } | null> {
    if (caller.sessionId) {
        return prisma.agentOrchestrationRun.findFirst({
            where: { coordinatorSessionId: caller.sessionId, ownerId: caller.userId, status: "active" },
            select: { id: true, ownerId: true }
        });
    }
    if (!caller.runId) return null;
    return prisma.agentOrchestrationRun.findFirst({
        where: { id: caller.runId, ownerId: caller.userId, status: "active" },
        select: { id: true, ownerId: true }
    });
}

export type ReportKind = "worker_done" | "question" | "escalation";

/**
 * A worker reporting. Only the session currently dispatched on that task may
 * report on it, so a stale retry cannot complete the wrong attempt.
 */
export async function report(
    sessionId: string,
    taskId: string,
    kind: ReportKind,
    body: string,
    outcome: "succeeded" | "failed" | null
): Promise<void> {
    const task = await prisma.agentOrchestrationTask.findFirst({
        where: { id: taskId, sessionId, status: "dispatched" },
        select: { id: true, runId: true, title: true, run: { select: { coordinatorSessionId: true } } }
    });
    if (!task) {
        throw new OrchestrationRefusal(
            "This session is not working on that task now, so it cannot report on it."
        );
    }
    if (kind === "worker_done") {
        await prisma.agentOrchestrationTask.updateMany({
            where: { id: task.id, sessionId, status: "dispatched" },
            data: {
                status: outcome === "failed" ? "failed" : "completed",
                outcome: outcome ?? "succeeded",
                result: body,
                finishedAt: new Date()
            }
        });
    }
    await prisma.agentOrchestrationMessage.create({
        data: { runId: task.runId, taskId: task.id, fromSession: sessionId, kind, body }
    });
    const coordinator = task.run.coordinatorSessionId;
    if (coordinator) {
        const line =
            kind === "worker_done"
                ? `Task "${task.title}" (${task.id}) finished: ${outcome ?? "succeeded"}. Read it with orchestration_inbox.`
                : `Task "${task.title}" (${task.id}) has a ${kind === "question" ? "question" : "escalation"}. Read it with orchestration_inbox.`;
        await runtime.promptSession(coordinator, line).catch(() => undefined);
    }
    await advanceRun(task.runId);
}

/** Unread mail for a run, marked read. */
export async function readInbox(runId: string, limit = 20) {
    const rows = await prisma.agentOrchestrationMessage.findMany({
        where: { runId, readAt: null },
        orderBy: { createdAt: "asc" },
        take: limit,
        select: { id: true, taskId: true, kind: true, body: true, createdAt: true }
    });
    if (rows.length > 0) {
        await prisma.agentOrchestrationMessage.updateMany({
            where: { id: { in: rows.map((row) => row.id) } },
            data: { readAt: new Date() }
        });
    }
    return rows;
}

/** Answer a worker's question or escalation, and hand the answer to the worker. */
export async function answer(runId: string, messageId: string, text: string): Promise<void> {
    const message = await prisma.agentOrchestrationMessage.findFirst({
        where: { id: messageId, runId, kind: { in: ["question", "escalation"] } },
        select: { id: true, fromSession: true, answeredAt: true }
    });
    if (!message) throw new OrchestrationRefusal("No question with that id in this run.");
    if (message.answeredAt) throw new OrchestrationRefusal("That question has been answered.");
    await prisma.agentOrchestrationMessage.update({
        where: { id: message.id },
        data: { answer: text, answeredAt: new Date(), readAt: new Date() }
    });
    if (message.fromSession) await runtime.promptSession(message.fromSession, text);
}

/** Send the worker on a task a follow-up. */
export async function messageWorker(runId: string, taskId: string, text: string): Promise<void> {
    const task = await prisma.agentOrchestrationTask.findFirst({
        where: { id: taskId, runId },
        select: { sessionId: true }
    });
    if (!task?.sessionId) throw new OrchestrationRefusal("That task has no worker yet.");
    const session = await prisma.agentSession.findUnique({
        where: { id: task.sessionId },
        select: { state: true }
    });
    const state = (session?.state ?? "stopped") as core.AgentSessionState;
    if (core.isSessionOver(state)) throw new OrchestrationRefusal("That worker's session has ended.");
    if (core.isSessionQueued(state)) {
        throw new OrchestrationRefusal("That worker is still waiting for a free slot.");
    }
    await runtime.promptSession(task.sessionId, text);
}

/** A person answering a task's gate. */
export async function resolveGate(
    runId: string,
    taskId: string,
    approved: boolean,
    userId: string
): Promise<void> {
    const moved = await prisma.agentOrchestrationTask.updateMany({
        where: { id: taskId, runId, status: "blocked", blockedBy: "gate", gateResolution: null },
        data: {
            gateResolution: approved ? "approve" : plan.GATE_REJECT,
            gateResolvedBy: userId,
            gateResolvedAt: new Date()
        }
    });
    if (moved.count !== 1) throw new OrchestrationRefusal("That task is not waiting on a decision.");
    await advanceRun(runId);
}

/** Keep one variant of a fan-out and stop the others. */
export async function chooseVariant(runId: string, taskId: string): Promise<void> {
    const task = await prisma.agentOrchestrationTask.findFirst({
        where: { id: taskId, runId, groupId: { not: null } },
        select: { groupId: true }
    });
    if (!task?.groupId) throw new OrchestrationRefusal("That task is not one of several variants.");
    const others = await prisma.agentOrchestrationTask.findMany({
        where: { groupId: task.groupId, id: { not: taskId } },
        select: { id: true, sessionId: true, status: true }
    });
    await prisma.$transaction([
        prisma.agentOrchestrationTask.update({ where: { id: taskId }, data: { chosen: true } }),
        prisma.agentOrchestrationTask.updateMany({
            where: { groupId: task.groupId, id: { not: taskId } },
            data: { chosen: false }
        })
    ]);
    for (const other of others) {
        if (!other.sessionId) continue;
        if (!(await queue.cancelQueued(other.sessionId))) {
            await runtime.stopSession(other.sessionId).catch(() => undefined);
        }
    }
    await advanceRun(runId);
}

/** Cancel a run: nothing more is dispatched and its live sessions stop. */
export async function cancelRun(runId: string): Promise<void> {
    const run = await prisma.agentOrchestrationRun.findUnique({
        where: { id: runId },
        select: { coordinatorSessionId: true }
    });
    await prisma.agentOrchestrationRun.updateMany({
        where: { id: runId, status: "active" },
        data: { status: "cancelled", finishedAt: new Date() }
    });
    const tasks = await prisma.agentOrchestrationTask.findMany({
        where: { runId, status: "dispatched" },
        select: { sessionId: true }
    });
    const live = [run?.coordinatorSessionId, ...tasks.map((task) => task.sessionId)].filter(
        (id): id is string => Boolean(id)
    );
    for (const id of live) {
        if (!(await queue.cancelQueued(id))) await runtime.stopSession(id).catch(() => undefined);
    }
    await prisma.agentOrchestrationTask.updateMany({
        where: { runId, status: { in: ["pending", "ready", "blocked", "dispatched"] } },
        data: { status: "failed", outcome: "failed", result: "The run was canceled.", finishedAt: new Date() }
    });
}

/** The tasks of a run, for a tool or a screen. */
export function runTasks(runId: string) {
    return prisma.agentOrchestrationTask.findMany({
        where: { runId },
        select: TASK_SELECT,
        orderBy: { createdAt: "asc" },
        take: plan.RUN_BOUNDS.maxTasks * plan.RUN_BOUNDS.maxVariants
    });
}

/** Whether this account owns the run. Every screen action checks it first. */
export async function ownsRun(runId: string, ownerId: string): Promise<boolean> {
    return (await prisma.agentOrchestrationRun.count({ where: { id: runId, ownerId } })) === 1;
}

/** How many runs the page shows. Older ones are history nobody is acting on. */
const RUNS_SHOWN = 20;

/**
 * Everything the runs page draws, in a fixed number of reads: the latest runs
 * with their tasks, the questions nobody has answered, and the sessions of this
 * account that are waiting on it whether or not they belong to a run.
 */
export async function runsOverview(ownerId: string) {
    const runs = await prisma.agentOrchestrationRun.findMany({
        where: { ownerId },
        orderBy: { createdAt: "desc" },
        take: RUNS_SHOWN,
        select: {
            id: true,
            objective: true,
            status: true,
            cli: true,
            coordinatorSessionId: true,
            createdAt: true,
            finishedAt: true
        }
    });
    const ids = runs.map((run) => run.id);
    const [tasks, questions, waiting] = await Promise.all([
        prisma.agentOrchestrationTask.findMany({
            where: { runId: { in: ids } },
            select: { ...TASK_SELECT, runId: true },
            orderBy: { createdAt: "asc" },
            take: ids.length * plan.RUN_BOUNDS.maxTasks * plan.RUN_BOUNDS.maxVariants
        }),
        prisma.agentOrchestrationMessage.findMany({
            where: {
                runId: { in: ids },
                kind: { in: ["question", "escalation"] },
                answeredAt: null
            },
            select: { id: true, runId: true, taskId: true, body: true, createdAt: true },
            orderBy: { createdAt: "asc" },
            take: 50
        }),
        prisma.agentSession.findMany({
            where: { startedById: ownerId, state: "waiting" },
            select: { id: true, title: true, detail: true },
            orderBy: { updatedAt: "asc" },
            take: 20
        })
    ]);
    const sessionIds = tasks.map((task) => task.sessionId).filter((id): id is string => !!id);
    const states = sessionIds.length
        ? await prisma.agentSession.findMany({
              where: { id: { in: sessionIds } },
              select: { id: true, state: true }
          })
        : [];
    const stateOf = new Map(states.map((row) => [row.id, row.state]));
    return {
        runs: runs.map((run) => ({
            ...run,
            createdAt: run.createdAt.toISOString(),
            finishedAt: run.finishedAt?.toISOString() ?? null,
            tasks: tasks
                .filter((task) => task.runId === run.id)
                .map((task) => ({
                    id: task.id,
                    title: task.title,
                    status: task.status,
                    blockedBy: task.blockedBy,
                    dependsOn: task.dependsOn,
                    depth: task.depth,
                    cli: task.cli,
                    sessionId: task.sessionId,
                    sessionState: task.sessionId ? (stateOf.get(task.sessionId) ?? null) : null,
                    result: task.result,
                    groupId: task.groupId,
                    chosen: task.chosen,
                    gateQuestion: task.gateQuestion
                }))
        })),
        needs: plan.needsYou(
            tasks.map((task) => ({ ...task, runId: task.runId })),
            questions
        ),
        waiting
    };
}

export type RunsOverview = Awaited<ReturnType<typeof runsOverview>>;

/** The variants of one fan-out, for the compare screen. */
export async function variantGroup(groupId: string, ownerId: string) {
    const tasks = await prisma.agentOrchestrationTask.findMany({
        where: { groupId, run: { ownerId } },
        select: { id: true, runId: true, title: true, cli: true, status: true, sessionId: true, chosen: true, result: true },
        orderBy: { createdAt: "asc" },
        take: plan.RUN_BOUNDS.maxVariants
    });
    return tasks;
}

// ---------------------------------------------------------------------------
// The coordinator's verbs (ported from AO's `ao spawn`, `ao send`,
// `ao session ls`, `ao session claim-pr` and `ao preview`, Apache-2.0)
// ---------------------------------------------------------------------------

/** The roles a repository keeps; none for a repository that is gone. */
async function repoRoles(repoId: string): Promise<roles.RoleAgents> {
    const repo = await prisma.agentRepo.findUnique({ where: { id: repoId }, select: { roleAgents: true } });
    return roles.parseRoleAgents(repo?.roleAgents);
}

export interface SpawnInput {
    readonly clientKey: string;
    readonly title: string;
    readonly prompt: string;
    readonly role: "worker" | "reviewer";
    readonly agent: string | null;
    readonly model: string | null;
    /** The plan item it is for, from the run's objective. */
    readonly itemId?: string | null;
}

/**
 * Spawn a worker in the run: a task that depends on nothing, so it starts at
 * once when the run has a free slot and queues behind the others when it has
 * not. Idempotent on the caller's key: the same key answers the same task.
 * A model is checked here as well as at dispatch, so a bad one is refused to
 * the coordinator rather than turning up later as a failed task.
 */
export async function spawnWorker(
    run: { id: string; ownerId: string },
    input: SpawnInput
): Promise<{ taskId: string; sessionId: string | null; status: string }> {
    if (input.model) {
        const row = await prisma.agentOrchestrationRun.findUnique({
            where: { id: run.id },
            select: { cli: true, repoId: true }
        });
        const saved = row ? await repoRoles(row.repoId) : {};
        // The same order dispatch resolves the agent in.
        const cli = input.agent ?? saved[input.role]?.agent ?? row?.cli ?? roles.ROLE_DEFAULTS[input.role].agent;
        try {
            await startModel(run.ownerId, cli, input.model);
        } catch (error) {
            if (error instanceof sessions.SessionRefusal) throw new OrchestrationRefusal(error.message);
            throw error;
        }
    }
    const [taskId] = await addTasks(run.id, [
        {
            title: input.title,
            spec: input.prompt,
            dependsOn: [],
            cli: input.agent,
            gateQuestion: null,
            role: input.role,
            model: input.model,
            clientKey: input.clientKey,
            itemId: input.itemId ?? null
        }
    ]);
    const task = await prisma.agentOrchestrationTask.findUnique({
        where: { id: taskId! },
        select: { sessionId: true, status: true }
    });
    return { taskId: taskId!, sessionId: task?.sessionId ?? null, status: task?.status ?? "pending" };
}

/** The most children one read lists: every task a run may hold. */
const CHILDREN_CAP = plan.RUN_BOUNDS.maxTasks * plan.RUN_BOUNDS.maxVariants;

/**
 * A session the run's coordinator may act on: one dispatched for a task of
 * this run, started for the run's own person. Null for anything else - another
 * run's worker, the person's own sessions, the coordinator itself - so a
 * coordinator can never reach past its own children.
 */
export async function childSession(
    run: { id: string; ownerId: string },
    sessionId: string
): Promise<{ taskId: string; sessionId: string } | null> {
    const task = await prisma.agentOrchestrationTask.findFirst({
        where: { runId: run.id, sessionId },
        select: { id: true }
    });
    if (!task) return null;
    const owned = await prisma.agentSession.count({ where: { id: sessionId, startedById: run.ownerId } });
    return owned === 1 ? { taskId: task.id, sessionId } : null;
}

/** One child as the coordinator reads it. */
export interface RunChild {
    taskId: string;
    title: string;
    role: string;
    taskStatus: string;
    sessionId: string | null;
    agent: string | null;
    model: string | null;
    branch: string | null;
    /** `deriveSessionStatus`'s word, or null before a session exists. */
    status: string | null;
    pullRequest: { number: number; url: string } | null;
    checks: string | null;
    review: string | null;
}

/** Every task of the run with its session and derived status, oldest first. */
export async function runChildren(runId: string, now = new Date()): Promise<RunChild[]> {
    const [status, facts] = await Promise.all([
        import("@/lib/agents/session-status"),
        import("@/lib/agents/session-pr-facts")
    ]);
    const tasks = await prisma.agentOrchestrationTask.findMany({
        where: { runId },
        select: { id: true, title: true, role: true, status: true, sessionId: true, cli: true, model: true },
        orderBy: { createdAt: "asc" },
        take: CHILDREN_CAP
    });
    const ids = tasks.flatMap((task) => (task.sessionId ? [task.sessionId] : []));
    const [rows, pulls] = await Promise.all([
        ids.length
            ? prisma.agentSession.findMany({
                  where: { id: { in: ids } },
                  select: {
                      id: true,
                      cli: true,
                      model: true,
                      modelProvider: true,
                      branch: true,
                      state: true,
                      lastEventAt: true,
                      startedAt: true,
                      createdAt: true,
                      prNumber: true,
                      prUrl: true
                  }
              })
            : Promise.resolve([]),
        facts.readSessionPullRows(ids)
    ]);
    const byId = new Map(rows.map((row) => [row.id, row]));
    return tasks.map((task) => {
        const row = task.sessionId ? byId.get(task.sessionId) : undefined;
        const pullRows = row ? (pulls.get(row.id) ?? []) : [];
        const own = pullRows.find((pull) => pull.number === row?.prNumber) ?? pullRows[0];
        return {
            taskId: task.id,
            title: task.title,
            role: task.role,
            taskStatus: task.status,
            sessionId: task.sessionId,
            agent: row?.cli ?? task.cli,
            model: row?.model ? `${row.modelProvider ?? ""}/${row.model}`.replace(/^\//, "") : task.model,
            branch: row?.branch ?? null,
            status: row
                ? status.deriveSessionStatus(
                      status.sessionFactsFrom({
                          state: row.state as core.AgentSessionState,
                          lastEventAt: row.lastEventAt,
                          startedAt: row.startedAt,
                          createdAt: row.createdAt
                      }),
                      pullRows.map(facts.pullFactsOf),
                      now
                  )
                : null,
            pullRequest: row?.prNumber && row.prUrl ? { number: row.prNumber, url: row.prUrl } : null,
            checks: own?.checks ?? null,
            review: own?.review ?? null
        };
    });
}

// ---------------------------------------------------------------------------
// A run started from a Tasks selection
// ---------------------------------------------------------------------------

export interface ItemRunInput {
    readonly ownerId: string;
    readonly repoId: string;
    readonly cli: string;
    /** The model the person picked, resolved once by the caller; null when
     *  they left it on default, which is the repository's role default. */
    readonly modelChoice: core.SessionModelChoice | null;
    /** One coordinator that plans over the items, or one worker per item. */
    readonly mode: "coordinator" | "workers";
    readonly items: readonly (itemRules.PlanItem & { listId: string })[];
    /** The person's own words for the whole run. */
    readonly brief: string;
    /** What each worker does with its work once done. Absent: it waits. */
    readonly finish?: FinishMode | null;
}

/**
 * Start a run on Tasks items. Every item is linked to the run before anything
 * starts, so the first worker's card moves with it; a worker the coordinator
 * spawns beyond them is written into the first item's list. The caller has
 * already checked the person may change every item and owns the repository.
 */
export async function startRunFromItems(input: ItemRunInput): Promise<{ id: string; sessionId: string | null }> {
    if (input.items.length === 0 || input.items.length > plan.RUN_BOUNDS.maxTasks) {
        throw new OrchestrationRefusal(`A run takes from 1 to ${plan.RUN_BOUNDS.maxTasks} tasks.`);
    }
    const coordinator = input.mode === "coordinator";
    const { id } = await createRun({
        ownerId: input.ownerId,
        objective: itemRules.planObjective(input.items, input.brief),
        repoId: input.repoId,
        baseRef: "",
        cli: input.cli,
        coordinator,
        coordinatorModel: input.modelChoice,
        taskListId: input.items[0]!.listId,
        planItemIds: input.items.map((item) => item.id),
        finish: input.finish ?? null
    });
    if (!coordinator) {
        await addTasks(
            id,
            input.items.map((item) => ({
                title: `${item.reference} ${item.name}`.slice(0, 80),
                spec: itemRules.itemBrief(item, input.brief),
                dependsOn: [],
                // The agent the person picked, not the repository's worker
                // default: that is only for workers nobody chose an agent for.
                cli: input.cli,
                gateQuestion: null,
                model: input.modelChoice ? `${input.modelChoice.provider}/${input.modelChoice.model}` : null,
                clientKey: `item:${item.id}`,
                itemId: item.id
            }))
        );
    }
    const run = await prisma.agentOrchestrationRun.findUnique({
        where: { id },
        select: { coordinatorSessionId: true }
    });
    return { id, sessionId: run?.coordinatorSessionId ?? null };
}
