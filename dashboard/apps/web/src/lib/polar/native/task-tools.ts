/**
 * Claude Code's task-tracking tools - `TaskCreate`, `TaskGet`, `TaskList`,
 * `TaskUpdate` (https://code.claude.com/docs/en/agent-sdk/todo-tracking) -
 * and `EnterPlanMode`, for the native engine.
 *
 * The tasks are numbered from 1 the way Claude Code numbers them, and every
 * change is mirrored into the session's `todos`, the list `TodoWrite` keeps, so
 * the engine has one task list whichever tools the model calls. Polaris reads
 * the calls from the hook payloads (`applyTaskTool` in session-asks.ts): the
 * created id from the `Task #N` the result starts with.
 *
 * Imports only types from `tools.ts`, which lists these tools, so the two
 * modules never wait on each other at load time. Server-free.
 */

import { z } from "zod";
import type { NativeTool, SessionState, TaskRecord, ToolOutput } from "@/lib/polar/native/tools";

/** The most tasks one session keeps, as the hook reader keeps. */
export const TASKS_MOST = 100;

const fail = (text: string): ToolOutput => ({ text, isError: true });
const ok = (text: string): ToolOutput => ({ text });

/** Claude Code repairs `id` and `task_id` to `taskId` before it runs a call. */
const taskId = z.union([z.string().trim().min(1).max(40), z.number().int().min(1)]).transform(String);

function withTaskId<T extends z.ZodRawShape>(shape: T) {
    return z
        .preprocess((raw) => {
            if (!raw || typeof raw !== "object") return raw;
            const record = { ...(raw as Record<string, unknown>) };
            record.taskId ??= record.id ?? record.task_id;
            record.activeForm ??= record.active_form;
            delete record.id;
            delete record.task_id;
            delete record.active_form;
            return record;
        }, z.object({ taskId, ...shape }))
        .describe("A task by its id.");
}

/** Keeps `todos` in step with the tasks, in the order they were created. */
function mirror(state: SessionState): void {
    state.todos = [...state.tasks.values()].map((task) => ({
        content: task.subject,
        status: task.status,
        activeForm: task.activeForm ?? task.subject
    }));
}

function line(task: TaskRecord, state: SessionState): string {
    const open = task.blockedBy.filter((id) => state.tasks.get(id)?.status !== "completed");
    const blocked = open.length ? ` (blocked by ${open.map((id) => `#${id}`).join(", ")})` : "";
    const owner = task.owner ? ` [owner: ${task.owner}]` : "";
    return `#${task.id} [${task.status}] ${task.subject}${owner}${blocked}`;
}

// ---------------------------------------------------------------- TaskCreate

const createInput = z.object({
    subject: z.string().trim().min(1).max(500).describe('A brief imperative title, such as "Run the tests".'),
    description: z.string().max(10_000).default("").describe("What needs to be done, in enough detail to do it."),
    activeForm: z.string().trim().min(1).max(500).optional().describe('The progressive form shown while it runs, such as "Running the tests".'),
    metadata: z.record(z.string(), z.unknown()).optional().describe("Anything to keep with the task.")
});

export const taskCreateTool: NativeTool<z.infer<typeof createInput>> = {
    name: "TaskCreate",
    description: [
        "Add a task to the session's task list, shown live to the user. Use it for work with three or more steps, or when the user lists several things.",
        "A new task starts pending. Set it in_progress with TaskUpdate when you start it and completed when it is fully done."
    ].join(" "),
    schema: createInput as unknown as z.ZodType<z.infer<typeof createInput>>,
    gate: "none",
    writes: false,
    async run(input, { state }) {
        if (state.tasks.size >= TASKS_MOST) return fail(`The task list already has ${TASKS_MOST} tasks. Delete finished ones first.`);
        const id = String(state.nextTask++);
        state.tasks.set(id, {
            id,
            subject: input.subject,
            description: input.description,
            ...(input.activeForm ? { activeForm: input.activeForm } : {}),
            status: "pending",
            blocks: [],
            blockedBy: [],
            ...(input.metadata ? { metadata: input.metadata } : {})
        });
        mirror(state);
        return ok(`Task #${id} created successfully: ${input.subject}`);
    }
};

// ---------------------------------------------------------------- TaskGet

const getInput = withTaskId({});

export const taskGetTool: NativeTool<z.infer<typeof getInput>> = {
    name: "TaskGet",
    description: "Read one task in full: its subject, description, status, and which tasks it blocks or is blocked by.",
    schema: getInput as unknown as z.ZodType<z.infer<typeof getInput>>,
    gate: "none",
    writes: false,
    async run(input, { state }) {
        const task = state.tasks.get(input.taskId);
        if (!task) return fail(`No task #${input.taskId}. TaskList shows the ones there are.`);
        return ok(
            [
                `Task #${task.id}: ${task.subject}`,
                `Status: ${task.status}`,
                task.owner ? `Owner: ${task.owner}` : "",
                task.blockedBy.length ? `Blocked by: ${task.blockedBy.map((id) => `#${id}`).join(", ")}` : "",
                task.blocks.length ? `Blocks: ${task.blocks.map((id) => `#${id}`).join(", ")}` : "",
                task.description ? `Description:\n${task.description}` : "",
                task.metadata ? `Metadata: ${JSON.stringify(task.metadata)}` : ""
            ]
                .filter(Boolean)
                .join("\n")
        );
    }
};

// ---------------------------------------------------------------- TaskList

const listInput = z.object({});

export const taskListTool: NativeTool<z.infer<typeof listInput>> = {
    name: "TaskList",
    description: "List every task with its id, status and what blocks it.",
    schema: listInput,
    gate: "none",
    writes: false,
    async run(_input, { state }) {
        if (state.tasks.size === 0) return ok("No tasks yet.");
        return ok([...state.tasks.values()].map((task) => line(task, state)).join("\n"));
    }
};

// ---------------------------------------------------------------- TaskUpdate

const ids = z.array(taskId).max(TASKS_MOST);
const updateInput = withTaskId({
    status: z.enum(["pending", "in_progress", "completed", "deleted"]).optional().describe("deleted removes the task."),
    subject: z.string().trim().min(1).max(500).optional(),
    description: z.string().max(10_000).optional(),
    activeForm: z.string().trim().min(1).max(500).optional(),
    owner: z.string().trim().max(200).optional(),
    addBlocks: ids.optional().describe("Tasks that cannot start until this one is done."),
    addBlockedBy: ids.optional().describe("Tasks that must be done before this one."),
    metadata: z.record(z.string(), z.unknown()).optional().describe("Merged into the task's metadata; a null value removes a key.")
});

export const taskUpdateTool: NativeTool<z.infer<typeof updateInput>> = {
    name: "TaskUpdate",
    description: [
        "Change a task: its status (pending, in_progress, completed, or deleted to remove it), subject, description, owner, or dependencies.",
        "Mark a task completed only when it is fully done and verified."
    ].join(" "),
    schema: updateInput as unknown as z.ZodType<z.infer<typeof updateInput>>,
    gate: "none",
    writes: false,
    async run(input, { state }) {
        const task = state.tasks.get(input.taskId);
        if (!task) return fail(`No task #${input.taskId}. TaskList shows the ones there are.`);
        if (input.status === "deleted") {
            state.tasks.delete(task.id);
            for (const other of state.tasks.values()) {
                other.blocks = other.blocks.filter((id) => id !== task.id);
                other.blockedBy = other.blockedBy.filter((id) => id !== task.id);
            }
            mirror(state);
            return ok(`Task #${task.id} deleted.`);
        }
        const unknown = [...(input.addBlocks ?? []), ...(input.addBlockedBy ?? [])].filter((id) => !state.tasks.has(id) || id === task.id);
        if (unknown.length) return fail(`These are not other tasks in the list: ${unknown.map((id) => `#${id}`).join(", ")}.`);
        if (input.status) task.status = input.status;
        if (input.subject) task.subject = input.subject;
        if (input.description !== undefined) task.description = input.description;
        if (input.activeForm) task.activeForm = input.activeForm;
        if (input.owner !== undefined) task.owner = input.owner || undefined;
        for (const id of input.addBlocks ?? []) {
            if (!task.blocks.includes(id)) task.blocks.push(id);
            const other = state.tasks.get(id)!;
            if (!other.blockedBy.includes(task.id)) other.blockedBy.push(task.id);
        }
        for (const id of input.addBlockedBy ?? []) {
            if (!task.blockedBy.includes(id)) task.blockedBy.push(id);
            const other = state.tasks.get(id)!;
            if (!other.blocks.includes(task.id)) other.blocks.push(task.id);
        }
        if (input.metadata) {
            const merged: Record<string, unknown> = { ...(task.metadata ?? {}) };
            for (const [key, value] of Object.entries(input.metadata)) {
                if (value === null) delete merged[key];
                else merged[key] = value;
            }
            task.metadata = merged;
        }
        mirror(state);
        return ok(`Updated task #${task.id}: ${line(task, state)}`);
    }
};

// ---------------------------------------------------------------- EnterPlanMode

export const enterPlanModeTool: NativeTool<Record<string, never>> = {
    name: "EnterPlanMode",
    description: [
        "Use this tool proactively when you're about to start a non-trivial implementation task. Getting user sign-off on your approach before writing code prevents wasted effort and ensures alignment.",
        "Use it when: the task adds meaningful new functionality, there are several valid approaches, it changes existing behavior or structure, it touches more than two or three files, or the requirements are unclear.",
        "Skip it for single-line or few-line fixes, a single obvious function, tasks with very specific instructions, and pure research.",
        "In plan mode nothing may be changed: explore with Read, Glob and Grep, design the approach, ask with AskUserQuestion when a choice is the user's, then present the plan with ExitPlanMode for approval."
    ].join("\n"),
    schema: z.object({}) as unknown as z.ZodType<Record<string, never>>,
    gate: "none",
    writes: false,
    async run(_input, { state }) {
        if (state.mode === "plan") return ok("Already in plan mode. Present the plan with ExitPlanMode when it is ready.");
        state.modeBeforePlan = state.mode;
        state.mode = "plan";
        return ok("Entered plan mode. Explore and design without changing anything, then present the plan with ExitPlanMode.");
    }
};

export const TASK_TOOLS = [taskCreateTool, taskGetTool, taskListTool, taskUpdateTool] as const;
