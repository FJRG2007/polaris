/**
 * What a person does to their own Code sessions besides talking to them: the
 * Sessions screen's list (filtered by tag and status, active or archived),
 * archiving and unarchiving, the child sessions one of them started, and a
 * message from one of their sessions to another.
 *
 * Everything is scoped to the session's starter (`startedById`), never to the
 * repository's owner: archive, tags and messages are the starter's own, the
 * way Polar's Code history is. Lists are bounded and read a page at a time on
 * the `startedById` indexes.
 *
 * Server-only.
 */

import { pausedSessionIds } from "./machine/db";
import * as core from "@polaris/core";
import { prisma, type Prisma } from "@polaris/db";
import * as runtime from "@/lib/agents/session-runtime";
import * as queue from "@/lib/agents/session-queue";
import { readSessionCursor, sessionCursor } from "@/lib/agents/session-cursor";
import {
    deliverIntoSession,
    type DeliveryRefusal,
    type DeliveryResult
} from "@/lib/agents/session-deliver";
import {
    askState,
    FROM_SESSION_PREFIX,
    messageFromSession,
    readSessionMessage,
    SESSION_LIST_PAGE,
    statusOf,
    type SessionListQuery,
    type SessionListRow
} from "@/lib/agents/session-lifecycle-shared";

const OVER: core.AgentSessionState[] = ["stopped", "failed"];

/** The where clause of a Sessions screen page. Pure, so the scope is asserted. */
export function sessionListWhere(
    userId: string,
    query: SessionListQuery
): Prisma.AgentSessionWhereInput {
    const and: Prisma.AgentSessionWhereInput[] = [];
    switch (query.status) {
        case "live":
            and.push({ state: { notIn: OVER } });
            break;
        case "needs_you":
            and.push({ state: { in: ["waiting", "idle"] }, turnFailedAt: null });
            break;
        case "working":
            and.push({ state: { in: ["queued", "starting", "working"] }, turnFailedAt: null });
            break;
        case "failed":
            and.push({
                OR: [
                    { state: "failed" },
                    { turnFailedAt: { not: null }, state: { not: "stopped" } }
                ]
            });
            break;
        case "done":
            and.push({ state: "stopped" });
            break;
        default:
            break;
    }
    const after = query.after ? readSessionCursor(query.after) : null;
    if (after)
        and.push({
            OR: [{ createdAt: { lt: after.at } }, { createdAt: after.at, id: { lt: after.id } }]
        });
    if (query.q) and.push({ title: { contains: query.q, mode: "insensitive" } });
    return {
        startedById: userId,
        polarHiddenAt: query.view === "archived" ? { not: null } : null,
        contentDeletedAt: null,
        ...(query.tag ? { tags: { has: query.tag } } : {}),
        ...(and.length > 0 ? { AND: and } : {})
    };
}

const ROW_SELECT = {
    id: true,
    title: true,
    state: true,
    tags: true,
    turnFailedAt: true,
    polarHiddenAt: true,
    createdAt: true,
    repo: { select: { repoFullName: true } }
} as const;

type RowRecord = Prisma.AgentSessionGetPayload<{ select: typeof ROW_SELECT }>;

/** One stored session as a row; `label` words its state. Pure. */
export function rowOf(
    record: RowRecord,
    label: (state: core.AgentSessionState) => string
): SessionListRow {
    const state = (core.AGENT_SESSION_STATES as readonly string[]).includes(record.state)
        ? (record.state as core.AgentSessionState)
        : "failed";
    return {
        id: record.id,
        title: record.title,
        repo: record.repo?.repoFullName ?? "",
        state,
        stateLabel: label(state),
        live: !core.isSessionOver(state),
        failed: statusOf({ state, turnFailed: Boolean(record.turnFailedAt) }) === "failed",
        tags: record.tags,
        archived: Boolean(record.polarHiddenAt),
        createdAt: record.createdAt.toISOString()
    };
}

/** A page of the person's sessions under the filters, newest first. */
export async function listSessionRows(
    userId: string,
    query: SessionListQuery,
    label: (state: core.AgentSessionState) => string
): Promise<{ rows: SessionListRow[]; next: string | null }> {
    const records = await prisma.agentSession.findMany({
        where: sessionListWhere(userId, query),
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        take: SESSION_LIST_PAGE + 1,
        select: ROW_SELECT
    });
    const page = records.slice(0, SESSION_LIST_PAGE);
    const last = page.at(-1);
    return {
        rows: await withPaused(page.map((record) => rowOf(record, label))),
        next:
            records.length > SESSION_LIST_PAGE && last
                ? sessionCursor({ id: last.id, createdAt: last.createdAt.toISOString() })
                : null
    };
}

/** Archive (take out of the Code history) or bring back one of the person's
 *  sessions. Archiving only a finished one: a live one is still being worked
 *  on. False when nothing changed. */
export async function setArchived(
    userId: string,
    sessionId: string,
    archived: boolean
): Promise<boolean> {
    const { count } = await prisma.agentSession.updateMany({
        where: archived
            ? { id: sessionId, startedById: userId, state: { in: OVER }, polarHiddenAt: null }
            : {
                  id: sessionId,
                  startedById: userId,
                  polarHiddenAt: { not: null },
                  contentDeletedAt: null
              },
        data: { polarHiddenAt: archived ? new Date() : null }
    });
    return count > 0;
}

/** Most children a session's details list. */
export const CHILDREN_LISTED = 50;

/** Whether `sessionId` is one of the person's own sessions. */
async function ownSession(userId: string, sessionId: string): Promise<boolean> {
    const row = await prisma.agentSession.findFirst({
        where: { id: sessionId, startedById: userId },
        select: { id: true }
    });
    return row !== null;
}

/** The sessions one of the person's sessions started (its agent asked for
 *  them) or that were forked from it, newest first. */
export async function listChildSessions(
    userId: string,
    parentId: string,
    label: (state: core.AgentSessionState) => string
): Promise<SessionListRow[] | null> {
    if (!(await ownSession(userId, parentId))) return null;
    const records = await prisma.agentSession.findMany({
        where: { startedById: userId, OR: [{ spawnedById: parentId }, { parentId }] },
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        take: CHILDREN_LISTED,
        select: ROW_SELECT
    });
    return withPaused(records.map((record) => rowOf(record, label)));
}

/** Marks the rows whose machine is asleep, in one read. */
async function withPaused(rows: SessionListRow[]): Promise<SessionListRow[]> {
    const asleep = await pausedSessionIds(rows.map((row) => row.id));
    return asleep.size === 0 ? rows : rows.map((row) => (asleep.has(row.id) ? { ...row, paused: true } : row));
}

export type ChildRefusal = "notFound" | "notLive" | "notFinished" | "failed";

/** Interrupt, stop or archive a child of one of the person's sessions. */
export async function actOnChild(
    userId: string,
    parentId: string,
    childId: string,
    action: "interrupt" | "stop" | "archive"
): Promise<{ ok: true } | { refusal: ChildRefusal }> {
    const child = await prisma.agentSession.findFirst({
        where: { id: childId, startedById: userId, OR: [{ spawnedById: parentId }, { parentId }] },
        select: { id: true, state: true }
    });
    if (!child) return { refusal: "notFound" };
    const state = child.state as core.AgentSessionState;
    try {
        if (action === "archive") {
            return (await setArchived(userId, child.id, true))
                ? { ok: true }
                : { refusal: "notFinished" };
        }
        if (core.isSessionOver(state)) return { refusal: "notLive" };
        if (action === "interrupt") {
            if (core.isSessionQueued(state)) return { refusal: "notLive" };
            await runtime.interruptSession(child.id);
            return { ok: true };
        }
        if (!(await queue.cancelQueued(child.id))) await runtime.stopSession(child.id);
        void queue.sweepSessionQueue().catch(() => 0);
        return { ok: true };
    } catch (error) {
        console.error(`[agent-session] ${childId}: ${action} from its parent failed:`, error);
        return { refusal: "failed" };
    }
}

const WAIT_EACH_MS = 2_000;
/** How much of an agent's last answer a wait hands back. */
const WAIT_ANSWER = 4_000;
/** How long a message with nothing said after it counts as a turn on its way:
 *  the state only moves once the tool reports the turn. */
const SENT_MS = 60_000;

/** Whether the session was just sent a message it has not begun to answer. */
async function justSent(sessionId: string): Promise<boolean> {
    const last = await prisma.agentSessionMessage.findFirst({
        where: { sessionId, role: { in: ["user", "agent"] }, kind: "text" },
        orderBy: { createdAt: "desc" },
        select: { role: true, createdAt: true }
    });
    return last?.role === "user" && Date.now() - last.createdAt.getTime() < SENT_MS;
}

export interface WaitedSession {
    readonly id: string;
    readonly title: string;
    readonly state: core.AgentSessionState;
    /** Still on a turn, or not started. */
    readonly working: boolean;
    readonly failed: boolean;
    /** The agent's last words, once it stopped. */
    readonly answer: string | null;
}

/**
 * Hold until the person's sessions named stop working - all of them, or the
 * first - or until `ms` pass. Null when one of them is not theirs.
 */
export async function waitForSessions(
    userId: string,
    ids: readonly string[],
    until: "all" | "any",
    ms: number
): Promise<WaitedSession[] | null> {
    const wanted = [...new Set(ids)];
    const end = Date.now() + ms;
    for (;;) {
        const rows = await prisma.agentSession.findMany({
            where: { id: { in: wanted }, startedById: userId },
            select: { id: true, title: true, state: true, turnFailedAt: true }
        });
        if (rows.length !== wanted.length) return null;
        const seen = (
            await Promise.all(
                rows.map(async (row) => {
                    const status = statusOf({
                        state: row.state,
                        turnFailed: Boolean(row.turnFailedAt)
                    });
                    return {
                        id: row.id,
                        title: row.title,
                        state: row.state as core.AgentSessionState,
                        working:
                            status === "working" ||
                            (status === "needs_you" && (await justSent(row.id))),
                        failed: status === "failed"
                    };
                })
            )
        ).sort((a, b) => wanted.indexOf(a.id) - wanted.indexOf(b.id));
        const working = seen.filter((row) => row.working).length;
        const met = until === "all" ? working === 0 : working < seen.length;
        if (met || Date.now() + WAIT_EACH_MS > end)
            return Promise.all(
                seen.map(async (row) => {
                    const last = row.working
                        ? null
                        : await prisma.agentSessionMessage.findFirst({
                              where: { sessionId: row.id, role: "agent", kind: "text" },
                              orderBy: { createdAt: "desc" },
                              select: { body: true }
                          });
                    return { ...row, answer: last?.body.slice(0, WAIT_ANSWER) ?? null };
                })
            );
        await new Promise((resolve) => setTimeout(resolve, WAIT_EACH_MS));
    }
}

export type SendRefusal = "notFound" | "self";

export type Addressee =
    | { readonly id: string }
    | { readonly refusal: "notFound" | "self" }
    | { readonly refusal: "ambiguous"; readonly ids: readonly string[] };

/** How many sessions sharing a title a refusal names. */
const SAME_TITLE_SHOWN = 5;

/**
 * The session a title means, among the ones the person started: a running one
 * before a finished one, never an archived one, and never a guess between two
 * of the same title. The calling session is not a candidate.
 */
export async function findAddressee(
    userId: string,
    fromId: string | null,
    name: string
): Promise<Addressee> {
    const title = { equals: name, mode: "insensitive" as const };
    const titled = (live: boolean) =>
        prisma.agentSession.findMany({
            where: {
                startedById: userId,
                title,
                polarHiddenAt: null,
                state: live ? { notIn: OVER } : { in: OVER },
                ...(fromId ? { id: { not: fromId } } : {})
            },
            select: { id: true },
            orderBy: { createdAt: "desc" },
            take: SAME_TITLE_SHOWN
        });
    let rows = await titled(true);
    if (rows.length === 0) rows = await titled(false);
    if (rows.length === 1) return { id: rows[0]!.id };
    if (rows.length > 1) return { refusal: "ambiguous", ids: rows.map((row) => row.id) };
    const own = fromId
        ? await prisma.agentSession.findFirst({
              where: { id: fromId, startedById: userId, title },
              select: { id: true }
          })
        : null;
    return { refusal: own ? "self" : "notFound" };
}

/**
 * Send `text` to one of the person's sessions, from another of theirs (or
 * from them, with `fromId` null). Both must be sessions the person started.
 * Queued behind a running turn; a finished session starts again with it when
 * the person sends it from a screen; a stopped one stays stopped for anything else.
 */
export async function sendBetweenSessions(
    userId: string,
    fromId: string | null,
    toId: string,
    text: string,
    /** Typed by the person on a Polaris screen, which may start a stopped
     *  session again. A key, a tool call or another session never does. */
    byPerson = false,
    asking = false
): Promise<DeliveryResult | { refusal: SendRefusal }> {
    if (fromId === toId) return { refusal: "self" };
    let sender: { id: string; title: string } | null = null;
    if (fromId) {
        sender = await prisma.agentSession.findFirst({
            where: { id: fromId, startedById: userId },
            select: { id: true, title: true }
        });
        if (!sender) return { refusal: "notFound" };
    }
    if (!(await ownSession(userId, toId))) return { refusal: "notFound" };
    return deliverIntoSession(
        toId,
        userId,
        messageFromSession(sender, text, asking),
        undefined,
        byPerson && fromId === null
    );
}

/** Most messages from other sessions one inbox read hands back. */
export const INBOX_MAX = 20;

export interface InboxMessage {
    readonly from: string;
    readonly title: string;
    readonly text: string;
    readonly at: string;
    /** Still behind the running turn; it also arrives when the turn ends. */
    readonly waiting: boolean;
}

/** What other sessions of the same person sent this one, newest first, those
 *  still waiting included. Null when the session is not theirs. */
export async function sessionInbox(
    userId: string,
    sessionId: string
): Promise<InboxMessage[] | null> {
    if (!(await ownSession(userId, sessionId))) return null;
    const [queued, said] = await Promise.all([
        prisma.agentQueuedPrompt.findMany({
            where: { sessionId, text: { startsWith: FROM_SESSION_PREFIX } },
            orderBy: { createdAt: "desc" },
            take: INBOX_MAX,
            select: { text: true, createdAt: true }
        }),
        prisma.agentSessionMessage.findMany({
            where: { sessionId, role: "user", body: { startsWith: FROM_SESSION_PREFIX } },
            orderBy: { createdAt: "desc" },
            take: INBOX_MAX,
            select: { body: true, createdAt: true }
        })
    ]);
    const rows = [
        ...queued.map((row) => ({ body: row.text, at: row.createdAt, waiting: true })),
        ...said.map((row) => ({ body: row.body, at: row.createdAt, waiting: false }))
    ];
    return rows
        .sort((a, b) => b.at.getTime() - a.at.getTime())
        .slice(0, INBOX_MAX)
        .flatMap(({ body, at, waiting }) => {
            const read = readSessionMessage(body);
            return read
                ? [{ from: read.id, title: read.title, text: read.text, at: at.toISOString(), waiting }]
                : [];
        });
}

export type AskOutcome =
    | { readonly answer: string }
    | { readonly pending: true }
    | { readonly refusal: SendRefusal | DeliveryRefusal };

/** Send a question to another session and hold until it answers, or until `ms`
 *  pass. */
export async function askSession(
    userId: string,
    fromId: string | null,
    toId: string,
    text: string,
    ms: number
): Promise<AskOutcome> {
    const start = new Date();
    const end = start.getTime() + ms;
    const sent = await sendBetweenSessions(userId, fromId, toId, text, false, true);
    if ("refusal" in sent) return { refusal: sent.refusal };
    const sender = fromId
        ? await prisma.agentSession.findFirst({
              where: { id: fromId, startedById: userId },
              select: { id: true, title: true }
          })
        : null;
    const asked = messageFromSession(sender, text, true);
    for (;;) {
        const [row, delivered] = await Promise.all([
            prisma.agentSession.findFirst({
                where: { id: toId, startedById: userId },
                select: { state: true, turnFailedAt: true }
            }),
            prisma.agentSessionMessage.findFirst({
                where: {
                    sessionId: toId,
                    role: "user",
                    createdAt: { gte: start },
                    body: { contains: asked }
                },
                orderBy: { createdAt: "asc" },
                select: { createdAt: true }
            })
        ]);
        if (!row) return { refusal: "gone" };
        const answer = delivered
            ? await prisma.agentSessionMessage.findFirst({
                  where: {
                      sessionId: toId,
                      role: "agent",
                      kind: "text",
                      createdAt: { gte: delivered.createdAt }
                  },
                  orderBy: { createdAt: "desc" },
                  select: { body: true, createdAt: true }
              })
            : null;
        const state = askState({
            deliveredAt: delivered?.createdAt ?? null,
            status: statusOf({ state: row.state, turnFailed: Boolean(row.turnFailedAt) }),
            answeredAt: answer?.createdAt ?? null
        });
        if (state === "answered" && answer) return { answer: answer.body.slice(0, WAIT_ANSWER) };
        if (state === "failed") return { refusal: "failed" };
        if (Date.now() + WAIT_EACH_MS > end) return { pending: true };
        await new Promise((resolve) => setTimeout(resolve, WAIT_EACH_MS));
    }
}
