/**
 * What the watch reads and does, through the same services and checks the Code
 * screen uses: a session is only ever one this account reaches.
 *
 * Server-only.
 */

import { afterResponse } from "@/lib/after-response";
import { prisma } from "@polaris/db";
import * as core from "@polaris/core";
import * as queue from "@/lib/agents/session-queue";
import { WristRefusal } from "@/lib/polar/wrist/auth";
import * as runtime from "@/lib/agents/session-runtime";
import * as sessions from "@/lib/agents/session-service";
import { liveWindow } from "@/lib/polar/plan-usage/shape";
import { planUsageFor } from "@/lib/polar/plan-usage/service";
import * as permissions from "@/lib/agents/session-permissions";
import { promptAgentSession, startAgentSession } from "@/lib/agents/session-api";
import { clipped, WRIST_LIST, wristOrder, wristState } from "@/lib/polar/wrist/shapes";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** How many of the newest sessions the watch picks from. */
const PICKED_FROM = 60;
const PROJECTS = 6;

function projectName(view: sessions.SessionView): string {
    return view.repoFullName.split("/").pop() ?? "";
}

function agentRow(view: sessions.SessionView, asking: boolean) {
    return {
        id: view.id,
        title: clipped(view.title, 120),
        project: projectName(view),
        state: wristState(view.state, view.turnFailed === true, asking),
        at: view.lastEventAt ?? view.createdAt
    };
}

export async function wristHome(userId: string) {
    const views = await sessions.listSessions(userId, { limit: PICKED_FROM, polar: true });
    const pending = await prisma.agentPermissionRequest.findMany({
        where: { sessionId: { in: views.map((view) => view.id) }, status: "pending" },
        distinct: ["sessionId"],
        select: { sessionId: true }
    });
    const asking = new Set(pending.map((row) => row.sessionId));
    const rows = wristOrder(views.map((view) => agentRow(view, asking.has(view.id))));
    const projects = new Map<string, { id: string; name: string }>();
    for (const view of views) {
        if (projects.size === PROJECTS) break;
        if (view.repoId && !projects.has(view.repoId))
            projects.set(view.repoId, { id: view.repoId, name: projectName(view) });
    }
    return {
        waiting: rows.filter((row) => row.state === "waiting").length,
        agents: rows.slice(0, WRIST_LIST),
        projects: [...projects.values()]
    };
}

async function reached(userId: string, sessionId: string): Promise<sessions.SessionView> {
    const view = UUID.test(sessionId) ? await sessions.getSession(sessionId.toLowerCase(), userId) : null;
    if (!view) throw new WristRefusal(404, "gone");
    return view;
}

/** What a session is asking, in the shape a wrist can answer. */
export function wristQuestion(pending: permissions.PendingPermission | null) {
    if (!pending) return null;
    const ask = pending.ask;
    if (ask?.kind === "question") {
        const only = ask.questions.length === 1 ? ask.questions[0]! : null;
        return {
            requestId: pending.id,
            kind: "question" as const,
            text: clipped(ask.questions.map((entry) => entry.question).join("\n")),
            // Several questions, or several picks, are answered by saying so.
            options: only && !only.multiSelect ? only.options.map((option) => option.label) : []
        };
    }
    return {
        requestId: pending.id,
        kind: "permission" as const,
        text: clipped(ask?.kind === "plan" ? ask.plan : `${pending.tool}: ${pending.detail}`),
        options: [] as string[]
    };
}

export async function wristAgent(userId: string, sessionId: string) {
    const view = await reached(userId, sessionId);
    const [pending, answer] = await Promise.all([
        permissions.pendingPermission(view.id),
        prisma.agentSessionMessage.findFirst({
            where: { sessionId: view.id, role: "agent", kind: "text" },
            orderBy: [{ createdAt: "desc" }, { id: "desc" }],
            select: { body: true }
        })
    ]);
    const over = core.isSessionOver(view.state);
    return {
        ...agentRow(view, pending !== null && !over),
        doing: clipped(view.error ?? view.detail, 200),
        answer: clipped(answer?.body ?? ""),
        question: over ? null : wristQuestion(pending),
        canReply: !over && !core.isSessionQueued(view.state),
        canStop: !over
    };
}

/** Record an answer for a request of this session while it still runs. A second
 *  press of the same answer succeeds; a different or a late one says so. */
async function decide(
    userId: string,
    view: sessions.SessionView,
    requestId: string,
    choice: "allow" | "deny",
    answers: Record<string, string> | null
) {
    const outcome = await permissions.answerPermission(
        requestId,
        choice,
        userId,
        async (owner) => owner === view.id && !core.isSessionOver(view.state),
        answers ? { answers } : null
    );
    if (!outcome.ok) throw new WristRefusal(409, outcome.reason);
    return { status: outcome.status };
}

export async function wristDecide(
    userId: string,
    sessionId: string,
    input: { requestId: string; choice: "allow" | "deny"; option?: string }
) {
    const view = await reached(userId, sessionId);
    if (!input.option) return decide(userId, view, input.requestId, input.choice, null);
    const pending = await permissions.pendingPermission(view.id);
    if (pending?.id !== input.requestId || pending.ask?.kind !== "question")
        throw new WristRefusal(409, "answered");
    const asked = pending.ask.questions[0]!;
    if (!asked.options.some((option) => option.label === input.option)) throw new WristRefusal(400, "invalid");
    return decide(userId, view, input.requestId, input.choice, { [asked.question]: input.option });
}

/** What was said: the answer to an open question, else the next message. */
export async function wristReply(userId: string, sessionId: string, text: string) {
    const view = await reached(userId, sessionId);
    if (core.isSessionOver(view.state)) throw new WristRefusal(409, "ended");
    const pending = await permissions.pendingPermission(view.id);
    if (pending?.ask?.kind === "question" && pending.ask.questions.length === 1) {
        await decide(userId, view, pending.id, "allow", { [pending.ask.questions[0]!.question]: text });
        return { sent: true };
    }
    if (pending) {
        // "No, and do this instead": the words go with the refusal where the agent can take them.
        const { carried } = await permissions.denyPendingFor(view.id, userId, text);
        if (carried > 0) {
            await sessions.addSessionMessage(view.id, "user", text, userId);
            return { sent: true };
        }
    }
    await promptAgentSession({ userId }, view, text);
    return { sent: true };
}

export async function wristStop(userId: string, sessionId: string) {
    const view = await reached(userId, sessionId);
    if (core.isSessionOver(view.state)) return { stopped: true };
    if (!(await queue.cancelQueued(view.id))) await runtime.stopSession(view.id);
    afterResponse(() => queue.sweepSessionQueue().catch(() => 0));
    return { stopped: true };
}

/** A new task in a recent project, with the agent used there last and its own default model. */
export async function wristStart(userId: string, project: string | null, text: string) {
    const recent = await sessions.listSessions(userId, { limit: PICKED_FROM, mine: true });
    const last = recent.find((view) => project === null || view.repoId === project);
    if (!last) throw new WristRefusal(409, "no_project");
    const { session } = await startAgentSession(
        { userId },
        { repo: project === null ? "" : last.repoFullName, title: "", prompt: text, agent: last.cli, baseRef: "" }
    );
    return { id: session.id };
}

export async function wristUsage(userId: string) {
    const now = Date.now();
    const accounts = await planUsageFor(userId, { force: false });
    return {
        accounts: accounts.map((account) => ({
            id: account.id,
            name: account.name,
            provider: account.provider,
            status: account.reading.status,
            windows: account.reading.windows.map((window) => {
                const live = liveWindow(window, now);
                return { kind: live.kind, label: live.label, used: live.usedPercent, resetsAt: live.resetsAt };
            })
        }))
    };
}
