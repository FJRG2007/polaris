/**
 * What each of a person's running Code sessions is doing right now, small
 * enough to be read for all of them at once: the step it is on, how far along
 * its plan is, and the subagents it has working.
 */

import type { SessionTodo } from "@/lib/agents/session-asks";
import {
    subagentTreeFromEvents,
    type StoredSubagentEvent,
    type SubagentNode,
    type SubagentStatus
} from "@/lib/agents/session-subagents";

/** Sessions asked about in one read. */
export const ACTIVITY_MOST = 30;
/** Subagents a row lists; the session's own screen has them all. */
const SUBAGENTS_SHOWN = 12;

export interface ActivitySubagent {
    readonly id: string;
    readonly type: string;
    readonly description: string;
    readonly status: SubagentStatus;
    readonly startedAt: number | null;
    readonly endedAt: number | null;
    /** The tool it is using, or used last. */
    readonly tool: string | null;
}

export interface SessionActivity {
    readonly id: string;
    /** The tool the agent is using, or used last, and what it was given. */
    readonly step: {
        readonly tool: string;
        readonly input: string;
        readonly running: boolean;
    } | null;
    readonly plan: {
        readonly done: number;
        readonly total: number;
        readonly now: string | null;
    } | null;
    readonly subagents: readonly ActivitySubagent[];
    /** Subagents working, those the list leaves out included. */
    readonly running: number;
}

/** A stored event's detail is "Tool: what it was given". */
export function stepOf(
    last: { kind: string; subject: string; detail: string } | undefined
): SessionActivity["step"] {
    if (!last?.subject) return null;
    const prefix = `${last.subject}: `;
    return {
        tool: last.subject,
        input: last.detail.startsWith(prefix) ? last.detail.slice(prefix.length) : "",
        running: last.kind === "tool.start"
    };
}

export function planOf(todos: readonly SessionTodo[]): SessionActivity["plan"] {
    if (todos.length === 0) return null;
    return {
        done: todos.filter((todo) => todo.status === "completed").length,
        total: todos.length,
        now: todos.find((todo) => todo.status === "in_progress")?.text ?? null
    };
}

function shown(node: SubagentNode): ActivitySubagent {
    return {
        id: node.id,
        type: node.type,
        description: node.description,
        status: node.status,
        startedAt: node.startedAt,
        endedAt: node.endedAt,
        tool: node.steps.at(-1)?.tool ?? null
    };
}

/** The subagents of the turn under way: those launched since the last one
 *  ended at `turnAt`, and any still working from before it. */
export function subagentsNow(
    events: readonly StoredSubagentEvent[],
    turnAt: number
): Pick<SessionActivity, "subagents" | "running"> {
    const nodes = subagentTreeFromEvents(events).filter(
        (node) => node.status === "running" || (node.startedAt !== null && node.startedAt >= turnAt)
    );
    const working = nodes.filter((node) => node.status === "running");
    const rest = nodes.filter((node) => node.status !== "running").reverse();
    return {
        subagents: [...working, ...rest].slice(0, SUBAGENTS_SHOWN).map(shown),
        running: working.length
    };
}
