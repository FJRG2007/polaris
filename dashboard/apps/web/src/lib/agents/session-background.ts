/**
 * The background commands and monitors a session's agent left running, and what
 * its subagents spent, read from its hook payloads.
 *
 * Claude Code names a command it moved to the background in the tool's answer
 * (`backgroundTaskId`), a Monitor it armed (`taskId`), and at the end of a turn
 * lists everything still in flight (`background_tasks` on Stop and
 * SubagentStop). Polaris's own engine answers a background command in words
 * that carry its id. No other engine reports any of it.
 *
 * Pure and total: a payload it does not recognize changes nothing.
 */

import { z } from "zod";

export const BACKGROUND_KINDS = ["shell", "monitor"] as const;
export type BackgroundKind = (typeof BACKGROUND_KINDS)[number];

export const BACKGROUND_STATES = ["running", "stopped", "ended"] as const;
export type BackgroundState = (typeof BACKGROUND_STATES)[number];

export interface BackgroundTask {
    readonly id: string;
    readonly kind: BackgroundKind;
    readonly command: string;
    readonly description: string;
    readonly state: BackgroundState;
    /** When Polaris first heard of it, and when it heard it was over. */
    readonly startedAt: number;
    readonly endedAt: number | null;
}

export interface LiveState {
    readonly tasks: readonly BackgroundTask[];
    /** Tokens a subagent used in all, by the id of the call that launched it. */
    readonly tokens: Readonly<Record<string, number>>;
}

export const NO_LIVE_STATE: LiveState = { tasks: [], tokens: {} };

const TASKS_KEPT = 40;
const TOKENS_KEPT = 100;
const COMMAND_MAX = 500;
/** The ids both engines give: `bash_1`, `shell_2`, `b7f3k2`. */
const TASK_ID = /^[A-Za-z0-9_-]{1,64}$/;

const word = z.string().max(200_000);
const payloadSchema = z.object({
    hook_event_name: z.string().max(100),
    tool_name: z.string().max(200).optional(),
    tool_use_id: z.string().max(128).optional(),
    agent_id: z.string().max(128).optional(),
    tool_input: z.record(z.string(), z.unknown()).optional(),
    tool_response: z.unknown().optional(),
    background_tasks: z.array(z.unknown()).max(500).optional()
});
const listedSchema = z.object({
    id: word,
    type: word,
    status: word.optional(),
    description: word.optional(),
    command: word.optional()
});

function clip(value: unknown): string {
    if (typeof value !== "string") return "";
    const flat = value.replace(/\s+/g, " ").trim();
    return flat.length > COMMAND_MAX ? `${flat.slice(0, COMMAND_MAX - 3)}...` : flat;
}

function record(value: unknown): Record<string, unknown> {
    return value && typeof value === "object" && !Array.isArray(value)
        ? (value as Record<string, unknown>)
        : {};
}

function taskId(value: unknown): string | null {
    return typeof value === "string" && TASK_ID.test(value) ? value : null;
}

/** The id a tool's answer gives the work it left running, or null. */
function startedTask(
    tool: string,
    response: unknown
): { id: string; kind: BackgroundKind } | null {
    if (tool === "Bash" || tool === "PowerShell") {
        const said =
            typeof response === "string"
                ? /^Command running in the background with ID: ([A-Za-z0-9_-]{1,64})\./.exec(
                      response
                  )?.[1]
                : record(response).backgroundTaskId;
        const id = taskId(said);
        return id ? { id, kind: "shell" } : null;
    }
    if (tool === "Monitor") {
        const id = taskId(record(response).taskId);
        return id ? { id, kind: "monitor" } : null;
    }
    return null;
}

const STOPPERS = new Set(["TaskStop", "KillShell", "KillBash"]);

function withTask(
    tasks: readonly BackgroundTask[],
    task: BackgroundTask
): readonly BackgroundTask[] {
    const rest = tasks.filter((each) => each.id !== task.id);
    const next = [...rest, task];
    if (next.length <= TASKS_KEPT) return next;
    // The finished ones go first, the oldest of them first.
    const drop = next.findIndex((each) => each.state !== "running");
    next.splice(drop < 0 ? 0 : drop, 1);
    return next;
}

/** What `payload` changes in `state`, or null when it changes nothing. */
export function applyBackground(
    state: LiveState,
    payload: unknown,
    at: number
): LiveState | null {
    const parsed = payloadSchema.safeParse(payload);
    if (!parsed.success) return null;
    const event = parsed.data;
    const name = event.hook_event_name;
    const tool = event.tool_name ?? "";

    if (name === "PostToolUse") {
        const input = event.tool_input ?? {};
        const started = startedTask(tool, event.tool_response);
        if (started)
            return {
                ...state,
                tasks: withTask(state.tasks, {
                    ...started,
                    command: clip(input.command),
                    description: clip(input.description),
                    state: "running",
                    startedAt: at,
                    endedAt: null
                })
            };
        if (STOPPERS.has(tool)) {
            const id = taskId(
                record(event.tool_response).task_id ?? input.task_id ?? input.shell_id
            );
            const found = state.tasks.find((each) => each.id === id && each.state === "running");
            if (!found) return null;
            return {
                ...state,
                tasks: state.tasks.map((each) =>
                    each === found ? { ...each, state: "stopped", endedAt: at } : each
                )
            };
        }
        if (tool === "Agent" || tool === "Task") {
            const spent = record(event.tool_response).totalTokens;
            const call = event.tool_use_id;
            if (!call || typeof spent !== "number" || !Number.isFinite(spent) || spent <= 0)
                return null;
            const entries = Object.entries(state.tokens).slice(-(TOKENS_KEPT - 1));
            return {
                ...state,
                tokens: { ...Object.fromEntries(entries), [call]: Math.round(spent) }
            };
        }
        return null;
    }

    if ((name === "Stop" || name === "SubagentStop") && event.background_tasks) {
        const listed = new Map<string, z.infer<typeof listedSchema>>();
        for (const entry of event.background_tasks) {
            const one = listedSchema.safeParse(entry);
            if (one.success && (one.data.type === "shell" || one.data.type === "monitor"))
                listed.set(one.data.id, one.data);
        }
        let changed = false;
        let tasks: readonly BackgroundTask[] = state.tasks.map((each) => {
            if (each.state !== "running" || listed.has(each.id)) return each;
            changed = true;
            return { ...each, state: "ended", endedAt: at };
        });
        for (const [id, one] of listed) {
            if (!taskId(id) || tasks.some((each) => each.id === id)) continue;
            changed = true;
            tasks = withTask(tasks, {
                id,
                kind: one.type as BackgroundKind,
                command: clip(one.command),
                description: clip(one.description),
                state: "running",
                startedAt: at,
                endedAt: null
            });
        }
        return changed ? { ...state, tasks } : null;
    }

    if (name === "SessionEnd") {
        if (!state.tasks.some((each) => each.state === "running")) return null;
        return { ...state, tasks: endedTasks(state.tasks, at) };
    }
    return null;
}

/** Whether `payload` can end work already kept, which applying it to an empty
 *  state cannot show. */
export function mayEndTasks(payload: unknown): boolean {
    const { hook_event_name: name, tool_name: tool, background_tasks: listed } = record(payload);
    if (name === "SessionEnd") return true;
    if (name === "Stop" || name === "SubagentStop") return Array.isArray(listed);
    return name === "PostToolUse" && typeof tool === "string" && STOPPERS.has(tool);
}

/** Nothing of a session outlives it. */
export function endedTasks(
    tasks: readonly BackgroundTask[],
    at: number
): readonly BackgroundTask[] {
    return tasks.map((each) =>
        each.state === "running" ? { ...each, state: "ended", endedAt: at } : each
    );
}

const storedSchema = z.object({
    tasks: z
        .array(
            z.object({
                id: z.string().regex(TASK_ID),
                kind: z.enum(BACKGROUND_KINDS),
                command: z.string(),
                description: z.string(),
                state: z.enum(BACKGROUND_STATES),
                startedAt: z.number(),
                endedAt: z.number().nullable()
            })
        )
        .catch([]),
    tokens: z.record(z.string(), z.number()).catch({})
});

export function storedLiveState(value: unknown): LiveState {
    const parsed = storedSchema.safeParse(value);
    return parsed.success ? parsed.data : NO_LIVE_STATE;
}

/**
 * The file a background command writes to, as Claude Code's own answer names
 * it: an absolute `.output` file in its tasks folder. Null for anything else,
 * so nothing an agent printed can point a read elsewhere.
 */
export function shellOutputPath(resultText: string, id: string): string | null {
    if (!resultText.includes(id)) return null;
    const path = /Output is being written to: (\/[A-Za-z0-9._\/-]{1,1024}\.output)\b/.exec(
        resultText
    )?.[1];
    if (!path || path.split("/").includes("..")) return null;
    return path.endsWith(`/tasks/${id}.output`) ? path : null;
}
