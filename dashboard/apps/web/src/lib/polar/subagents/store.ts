/**
 * Subagent runs in the database, always read and written for their owner.
 * A row still marked running that no process holds any more (the dashboard
 * restarted under it) reads as interrupted. "Holds" is read across processes:
 * the one running a subagent touches its row every `HEARTBEAT_MS`, so a row
 * touched lately is somebody's live run even when this process is not it.
 *
 * Server-only.
 */

import { z } from "zod";
import type { ModelMessage } from "ai";
import { Prisma, prisma } from "@polaris/db";
import { isRunning } from "@/lib/polar/subagents/registry";
import {
    STEPS_LISTED,
    SUMMARY_MAX,
    statusOf,
    stepsOf,
    type SubagentDetail,
    type SubagentLine,
    type SubagentStatus,
    type SubagentStep,
    type SubagentView
} from "@/lib/polar/subagents/shared";

const SELECT = {
    id: true,
    threadId: true,
    toolCallId: true,
    kind: true,
    name: true,
    description: true,
    model: true,
    provider: true,
    background: true,
    status: true,
    failure: true,
    summary: true,
    steps: true,
    inputTokens: true,
    outputTokens: true,
    startedAt: true,
    endedAt: true,
    heartbeatAt: true
} as const;

/** How often a process touches the runs it holds. */
export const HEARTBEAT_MS = 30_000;
/** How often a process looks for a stop asked of its runs elsewhere. */
export const STOP_POLL_MS = 5_000;
/** A run untouched for this long is held by no process. */
export const HEARTBEAT_STALE_MS = 3 * HEARTBEAT_MS;

/** Whether some process still holds a row marked running. */
export function heldSomewhere(
    row: { id: string; startedAt: Date; heartbeatAt: Date | null },
    now: number = Date.now()
): boolean {
    if (isRunning(row.id)) return true;
    return (row.heartbeatAt ?? row.startedAt).getTime() >= now - HEARTBEAT_STALE_MS;
}

/** Rows marked running that a process touched lately; one written before the
 *  heartbeat existed reads by when it started. */
function liveWhere(now: number): Prisma.PolarSubagentRunWhereInput {
    const since = new Date(now - HEARTBEAT_STALE_MS);
    return {
        status: "running",
        OR: [{ heartbeatAt: { gte: since } }, { heartbeatAt: null, startedAt: { gte: since } }]
    };
}

/** Most runs listed for one chat. */
const LISTED = 100;
/** Biggest stored conversation; past it the oldest tool results are cut. */
const MESSAGES_BYTES_MAX = 512 * 1024;
const uuidSchema = z.string().uuid();

type Row = Prisma.PolarSubagentRunGetPayload<{ select: typeof SELECT }>;

function viewOf({ heartbeatAt, ...row }: Row): SubagentView {
    const stored = statusOf(row.status);
    return {
        ...row,
        status: stored === "running" && !heldSomewhere({ ...row, heartbeatAt }) ? "interrupted" : stored,
        steps: stepsOf(row.steps),
        startedAt: row.startedAt.getTime(),
        endedAt: row.endedAt?.getTime() ?? null
    };
}

export interface NewSubagentRun {
    id: string;
    userId: string;
    threadId: string;
    toolCallId: string | null;
    resumedFrom: string | null;
    kind: string;
    agentId: string | null;
    name: string;
    description: string;
    prompt: string;
    provider: string;
    model: string;
    background: boolean;
    /** When it starts: the order runs are admitted in, so it is set here. */
    startedAt?: Date;
}

export async function createSubagentRun(input: NewSubagentRun): Promise<void> {
    const startedAt = input.startedAt ?? new Date();
    await prisma.polarSubagentRun.create({ data: { ...input, startedAt, heartbeatAt: startedAt } });
}

/** The limits a new run is held to. */
export interface RunLimits {
    /** Most of the person's runs live at once, across every process. */
    maxRunning: number;
    /** Most runs the prompt allows; null for no ceiling. */
    cap: number | null;
    /** When that prompt was sent: runs from then on count against `cap`. */
    since: Date | null;
}

/**
 * Whether a run whose row is already written is inside the limits, counted on
 * the rows themselves so it holds across processes. Runs are ordered by
 * (startedAt, id) and a run counts itself, so two starts racing in two
 * processes are never both let past the last place: at worst both are refused.
 */
export async function admissionOf(
    run: { id: string; userId: string; threadId: string; startedAt: Date },
    limits: RunLimits,
    now: number = Date.now()
): Promise<"too_many" | "size_cap" | null> {
    const ahead: Prisma.PolarSubagentRunWhereInput = {
        OR: [{ startedAt: { lt: run.startedAt } }, { startedAt: run.startedAt, id: { lte: run.id } }]
    };
    if (limits.cap !== null && limits.since) {
        const used = await prisma.polarSubagentRun.count({
            where: { AND: [{ userId: run.userId, threadId: run.threadId, startedAt: { gte: limits.since } }, ahead] }
        });
        if (used > limits.cap) return "size_cap";
    }
    const running = await prisma.polarSubagentRun.count({
        where: { AND: [{ userId: run.userId }, liveWhere(now), ahead] }
    });
    return running > limits.maxRunning ? "too_many" : null;
}

/** Takes back the row of a run that was refused before it did anything. */
export async function dropRefusedRun(id: string, userId: string): Promise<void> {
    await prisma.polarSubagentRun.deleteMany({ where: { id, userId, status: "running" } });
}

/** Marks the runs this process holds as still held. */
export async function touchRuns(ids: readonly string[]): Promise<void> {
    if (ids.length === 0) return;
    await prisma.polarSubagentRun.updateMany({
        where: { id: { in: [...ids] }, status: "running" },
        data: { heartbeatAt: new Date() }
    });
}

/**
 * Asks whichever process holds them to stop the person's live runs: one run,
 * or every run of a chat. The holder reads it on its next poll (`runner.ts`,
 * `checkHeldRuns`), so a stop sent to any process reaches every process.
 * Counts the live runs it reached; never another person's.
 */
export async function requestStop(
    userId: string,
    which: { id: string } | { threadId: string },
    now: number = Date.now()
): Promise<number> {
    const result = await prisma.polarSubagentRun.updateMany({
        where: { AND: [{ userId, ...which }, liveWhere(now)] },
        data: { stopRequestedAt: new Date(now) }
    });
    return result.count;
}

/** Which of the runs this process holds were asked to stop. */
export async function stopsRequested(ids: readonly string[]): Promise<string[]> {
    if (ids.length === 0) return [];
    const rows = await prisma.polarSubagentRun.findMany({
        where: { id: { in: [...ids] }, status: "running", stopRequestedAt: { not: null } },
        select: { id: true }
    });
    return rows.map((row) => row.id);
}

/** Model messages small enough to keep: a long tool result is cut first. */
export function boundedMessages(messages: readonly ModelMessage[]): ModelMessage[] {
    let kept = [...messages];
    while (kept.length > 1 && JSON.stringify(kept).length > MESSAGES_BYTES_MAX) {
        // The task itself stays; the oldest exchange after it goes.
        kept = [kept[0]!, ...kept.slice(2)];
    }
    return kept;
}

export interface SubagentProgress {
    steps: SubagentStep[];
    messages: readonly ModelMessage[];
    inputTokens: number;
    outputTokens: number;
}

export async function saveSubagentProgress(id: string, progress: SubagentProgress): Promise<void> {
    await prisma.polarSubagentRun.update({
        where: { id },
        data: {
            steps: progress.steps.slice(-STEPS_LISTED) as unknown as Prisma.InputJsonValue,
            messages: boundedMessages(progress.messages) as unknown as Prisma.InputJsonValue,
            inputTokens: progress.inputTokens,
            outputTokens: progress.outputTokens
        }
    });
}

export async function endSubagentRun(
    id: string,
    end: { status: Exclude<SubagentStatus, "running">; summary: string; failure: string | null }
): Promise<void> {
    await prisma.polarSubagentRun.update({
        where: { id },
        data: {
            status: end.status,
            summary: end.summary.slice(0, SUMMARY_MAX),
            failure: end.failure,
            endedAt: new Date()
        }
    });
}

/** A chat's subagents, oldest first; none for a chat that is not the person's. */
export async function listSubagentRuns(userId: string, threadId: string): Promise<SubagentView[]> {
    if (!uuidSchema.safeParse(threadId).success) return [];
    const rows = await prisma.polarSubagentRun.findMany({
        where: { userId, threadId },
        select: SELECT,
        orderBy: { startedAt: "desc" },
        take: LISTED
    });
    return rows.reverse().map(viewOf);
}

function textOf(content: unknown): string {
    if (typeof content === "string") return content;
    if (!Array.isArray(content)) return "";
    return content
        .map((part: { type?: unknown; text?: unknown }) =>
            part?.type === "text" && typeof part.text === "string" ? part.text : ""
        )
        .filter(Boolean)
        .join("\n");
}

/** A stored conversation as transcript lines: the task, steers, words, steps. */
export function linesOf(raw: unknown): SubagentLine[] {
    if (!Array.isArray(raw)) return [];
    const lines: SubagentLine[] = [];
    let asked = false;
    for (const message of raw as { role?: unknown; content?: unknown }[]) {
        if (message?.role === "user") {
            const text = textOf(message.content);
            if (text) lines.push({ role: asked ? "steer" : "task", text });
            asked = true;
        } else if (message?.role === "assistant") {
            const parts = Array.isArray(message.content) ? message.content : [message.content];
            for (const entry of parts as unknown[]) {
                if (typeof entry === "string") {
                    if (entry.trim()) lines.push({ role: "assistant", text: entry });
                    continue;
                }
                const part = entry as { type?: unknown; text?: unknown; toolName?: unknown } | null;
                if (part?.type === "text" && typeof part.text === "string" && part.text.trim())
                    lines.push({ role: "assistant", text: part.text });
                else if (part?.type === "tool-call" && typeof part.toolName === "string")
                    lines.push({ role: "tool", text: "", tool: part.toolName });
            }
        }
    }
    return lines;
}

/** One of the person's subagents with its transcript, or null. */
export async function subagentDetail(userId: string, id: string): Promise<SubagentDetail | null> {
    if (!uuidSchema.safeParse(id).success) return null;
    const row = await prisma.polarSubagentRun.findFirst({
        where: { id, userId },
        select: { ...SELECT, prompt: true, messages: true }
    });
    if (!row) return null;
    const { prompt, messages, ...rest } = row;
    return { ...viewOf(rest), prompt, lines: linesOf(messages) };
}

/** What a resume continues from: an ended run of the person's in this chat. */
export async function resumableRun(userId: string, threadId: string, id: string) {
    const row = await prisma.polarSubagentRun.findFirst({
        where: { id, userId, threadId },
        select: {
            id: true,
            kind: true,
            agentId: true,
            name: true,
            messages: true,
            status: true,
            startedAt: true,
            heartbeatAt: true
        }
    });
    // Still held here, or by another process that touched it lately.
    if (!row || isRunning(row.id) || (row.status === "running" && heldSomewhere(row))) return null;
    const { startedAt: _startedAt, heartbeatAt: _heartbeatAt, ...run } = row;
    return { ...run, messages: Array.isArray(run.messages) ? (run.messages as ModelMessage[]) : [] };
}

/**
 * The background runs that ended since the parent last heard, marked as
 * delivered: their summaries go into its next turn.
 */
export async function takeFinishedBackground(
    userId: string,
    threadId: string
): Promise<{ id: string; name: string; description: string; status: string; summary: string }[]> {
    const rows = await prisma.polarSubagentRun.findMany({
        where: { userId, threadId, background: true, delivered: false, endedAt: { not: null } },
        select: { id: true, name: true, description: true, status: true, summary: true },
        orderBy: { endedAt: "asc" },
        take: 10
    });
    if (rows.length === 0) return [];
    await prisma.polarSubagentRun.updateMany({
        where: { id: { in: rows.map((row) => row.id) }, userId },
        data: { delivered: true }
    });
    return rows;
}

/** Marks rows no process holds as interrupted, so they stop reading as running. */
export async function settleInterrupted(userId: string, threadId: string): Promise<void> {
    const rows = await prisma.polarSubagentRun.findMany({
        where: { userId, threadId, status: "running" },
        select: { id: true, startedAt: true, heartbeatAt: true },
        take: LISTED
    });
    const now = Date.now();
    const gone = rows.filter((row) => !heldSomewhere(row, now)).map((row) => row.id);
    if (gone.length === 0) return;
    await prisma.polarSubagentRun.updateMany({
        where: { id: { in: gone }, userId, status: "running" },
        data: { status: "interrupted", endedAt: new Date() }
    });
}
