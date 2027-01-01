/**
 * Every Code session an account reaches, read for the live view: a page of the
 * list, one session with its parts, its ports and a background command's
 * output. Each read takes the reader and checks the session against them.
 *
 * The list costs the same few queries however many sessions there are, and
 * nothing in it asks a session's machine.
 */

import * as shape from "./shape";
import * as core from "@polaris/core";
import { reachOf } from "@/lib/polar/code-board";
import { prisma, type Prisma } from "@polaris/db";
import { shellQuote } from "@/lib/agents/session-hooks";
import { storedTodos } from "@/lib/agents/session-asks";
import { sessionActivity } from "@/lib/polar/code-activity";
import { runInSession } from "@/lib/agents/session-runtime";
import { userHasManage, type SessionUser } from "@/lib/session";
import { pendingPermission } from "@/lib/agents/session-permissions";
import { subagentTreeFromEvents } from "@/lib/agents/session-subagents";
import { readSessionCursor, sessionCursor } from "@/lib/agents/session-cursor";
import { getSession, sessionSubagentEvents } from "@/lib/agents/session-service";
import { sessionPreviewPorts, type PreviewPortsAnswer } from "@/lib/agents/session-preview";
import { endedTasks, shellOutputPath, storedLiveState } from "@/lib/agents/session-background";

const OVER = ["stopped", "failed"];
const OUTPUT_BYTES = 16_000;

const SELECT = {
    id: true,
    title: true,
    cli: true,
    state: true,
    detail: true,
    model: true,
    contextModel: true,
    turnFailedAt: true,
    startedAt: true,
    createdAt: true,
    finishedAt: true,
    lastEventAt: true,
    linesAdded: true,
    linesRemoved: true,
    todos: true,
    repo: { select: { repoFullName: true } }
} as const;

type Record_ = Prisma.AgentSessionGetPayload<{ select: typeof SELECT }>;

const ASKING: Prisma.AgentSessionWhereInput = { permissionRequests: { some: { status: "pending" } } };

/** The sessions of one state, the same reading `liveStateOf` gives a row. */
export function groupWhere(group: shape.LiveSessionState): Prisma.AgentSessionWhereInput {
    const quiet = (failed: boolean): Prisma.AgentSessionWhereInput => ({
        state: "idle",
        turnFailedAt: failed ? { not: null } : null,
        NOT: ASKING
    });
    switch (group) {
        case "waiting":
            return { state: { notIn: OVER }, OR: [{ state: "waiting" }, ASKING] };
        case "working":
            return { state: { in: ["queued", "starting", "working"] }, NOT: ASKING };
        case "failed":
            return { OR: [{ state: "failed" }, quiet(true)] };
        case "finished":
            return { OR: [{ state: "stopped" }, quiet(false)] };
    }
}

async function mayRead(user: SessionUser): Promise<boolean> {
    return userHasManage(user, "agents.read");
}

/** The rows as the list shows them: one more query for the open questions and
 *  one for what the running ones are doing. */
async function rowsOf(records: readonly Record_[]): Promise<shape.LiveRow[]> {
    if (records.length === 0) return [];
    const running = records.filter((record) => !OVER.includes(record.state) && record.state !== "idle");
    const [asks, activity] = await Promise.all([
        prisma.agentPermissionRequest.findMany({
            where: { sessionId: { in: records.map((record) => record.id) }, status: "pending" },
            select: { sessionId: true, tool: true }
        }),
        sessionActivity(running)
    ]);
    const asking = new Map(asks.map((ask) => [ask.sessionId, ask.tool]));
    const doing = new Map(activity.map((each) => [each.id, each]));
    return records.map((record) => {
        const over = OVER.includes(record.state);
        const state = shape.liveStateOf({
            state: record.state,
            turnFailed: record.turnFailedAt !== null,
            asking: !over && asking.has(record.id)
        });
        const now = doing.get(record.id);
        const step = now?.step ?? null;
        const ended = record.finishedAt ?? record.lastEventAt ?? record.createdAt;
        return {
            id: record.id,
            title: record.title,
            repo: record.repo?.repoFullName ?? "",
            cli: record.cli,
            agent: core.agentCliById(record.cli)?.label ?? record.cli,
            model: record.contextModel || record.model || null,
            state,
            live: !over,
            startedAt: (record.startedAt ?? record.createdAt).toISOString(),
            endedAt: state === "working" || state === "waiting" ? null : ended.toISOString(),
            added: record.linesAdded,
            removed: record.linesRemoved,
            asking: over ? null : (asking.get(record.id) ?? null),
            step: step ? { ...step, input: shape.scrubOutput(step.input) } : null,
            plan: now?.plan ?? null,
            detail: shape.scrubOutput(record.detail),
            subagentsRunning: now?.running ?? 0
        };
    });
}

/** A page of sessions: the ones waiting for the person first, newest first
 *  within each state. */
export async function livePage(user: SessionUser, query: shape.LiveQuery): Promise<shape.LivePage> {
    const empty: shape.LivePage = { rows: [], next: null };
    if (!(await mayRead(user))) return empty;
    const from = query.cursor ? shape.readLiveCursor(query.cursor) : { group: 0, after: "" };
    if (!from) return empty;
    const reach = reachOf(user.id, { repo: query.repo, agent: query.agent });
    const picked: Record_[] = [];
    let next: string | null = null;
    for (let group = from.group; group < shape.LIVE_STATES.length; group++) {
        const state = shape.LIVE_STATES[group]!;
        if (query.state && query.state !== state) continue;
        const after = group === from.group && from.after ? readSessionCursor(from.after) : null;
        const room = shape.LIVE_PAGE - picked.length;
        if (room === 0) {
            next = shape.writeLiveCursor({ group, after: "" });
            break;
        }
        const records = await prisma.agentSession.findMany({
            where: {
                AND: [
                    reach,
                    groupWhere(state),
                    { polarHiddenAt: null },
                    after
                        ? {
                              OR: [
                                  { createdAt: { lt: after.at } },
                                  { createdAt: after.at, id: { lt: after.id } }
                              ]
                          }
                        : {}
                ]
            },
            orderBy: [{ createdAt: "desc" }, { id: "desc" }],
            take: room + 1,
            select: SELECT
        });
        const page = records.slice(0, room);
        picked.push(...page);
        const last = page.at(-1);
        if (records.length > room && last) {
            next = shape.writeLiveCursor({
                group,
                after: sessionCursor({ id: last.id, createdAt: last.createdAt.toISOString() })
            });
            break;
        }
    }
    return { rows: await rowsOf(picked), next };
}

/** One session with its subagents, task list, background work and question, or
 *  null when the reader may not open it. */
export async function liveDetail(
    user: SessionUser,
    sessionId: string
): Promise<shape.LiveDetail | null> {
    if (!(await mayRead(user)) || !(await getSession(sessionId, user.id))) return null;
    const canManage = await userHasManage(user, "agents.manage");
    const record = await prisma.agentSession.findUnique({
        where: { id: sessionId },
        select: { ...SELECT, liveState: true }
    });
    if (!record) return null;
    const [rows, events, permission] = await Promise.all([
        rowsOf([record]),
        sessionSubagentEvents(sessionId),
        canManage && !OVER.includes(record.state) ? pendingPermission(sessionId) : null
    ]);
    const kept = storedLiveState(record.liveState);
    const over = OVER.includes(record.state);
    const tasks = over
        ? endedTasks(kept.tasks, (record.finishedAt ?? record.createdAt).getTime())
        : kept.tasks;
    return {
        row: rows[0]!,
        canManage,
        permission,
        subagents: subagentTreeFromEvents(events).map(({ transcriptPath: _path, ...node }) => ({
            ...node,
            description: shape.scrubOutput(node.description),
            tokens: (node.toolUseId ? kept.tokens[node.toolUseId] : undefined) ?? null
        })),
        todos: storedTodos(record.todos),
        tasks: tasks.map((task) => ({
            ...task,
            command: shape.scrubOutput(task.command),
            description: shape.scrubOutput(task.description)
        })),
        support: shape.engineSupport(record.cli)
    };
}

export async function livePorts(user: SessionUser, sessionId: string): Promise<PreviewPortsAnswer> {
    if (!(await mayRead(user)) || !(await getSession(sessionId, user.id)))
        return { kind: "unavailable" };
    return sessionPreviewPorts(sessionId);
}

/** The end of a background command's output, read from the file the agent said
 *  it writes to. */
export async function liveOutput(
    user: SessionUser,
    sessionId: string,
    taskId: string
): Promise<shape.LiveOutput | null> {
    if (!(await mayRead(user)) || !(await getSession(sessionId, user.id))) return null;
    const record = await prisma.agentSession.findUnique({
        where: { id: sessionId },
        select: { liveState: true }
    });
    // Only a command this session is known to have started.
    if (!storedLiveState(record?.liveState).tasks.some((task) => task.id === taskId)) return null;
    const said = await prisma.agentSessionMessage.findFirst({
        where: {
            sessionId,
            kind: "result",
            body: { contains: `/tasks/${taskId}.output` }
        },
        orderBy: { createdAt: "desc" },
        select: { body: true }
    });
    const path = said ? shellOutputPath(said.body, taskId) : null;
    if (!path) return { kind: "unreported" };
    try {
        const read = await runInSession(
            sessionId,
            `tail -c ${OUTPUT_BYTES + 1} -- ${shellQuote(path)}`,
            { evenIfFinished: true }
        );
        if (read.code !== 0) return { kind: "unavailable" };
        const cut = Buffer.byteLength(read.output) > OUTPUT_BYTES;
        // The first line of a cut read is half a line, which masking could miss.
        const text = cut ? read.output.slice(read.output.indexOf("\n") + 1) : read.output;
        return { kind: "output", text: shape.scrubOutput(text), cut };
    } catch (error) {
        console.error(`polar: could not read a command's output in ${sessionId}`, error);
        return { kind: "unavailable" };
    }
}
