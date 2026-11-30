/**
 * Claude Code's `Agent` tool (formerly `Task`) for the native engine
 * (https://code.claude.com/docs/en/sub-agents), and the subagent types a
 * session offers: the built-in `general-purpose`, `Explore` and `Plan`, and
 * the person's and the repository's own from `~/.claude/agents/*.md` and
 * `.claude/agents/*.md` (frontmatter `name`, `description`, `tools`,
 * `disallowedTools`, `model`, `maxTurns`; the body is the subagent's system
 * prompt).
 *
 * The tool only validates and hands the call to the engine (`subagent` in
 * the tool context), which runs the child: in the foreground, or in the
 * background with its report arriving as a notification; in a git worktree
 * of its own with `isolation: "worktree"`; and continued with `resume`, the
 * id an earlier run answered.
 *
 * `SendMessage` is Claude Code's way to talk to an agent already started: to
 * one still running it is handed in before its next model call (and, if its
 * turn was about to end, keeps it going); one that finished resumes in the
 * background with the message, its report arriving as a notification.
 *
 * Imports only types from `tools.ts`. Server-free.
 */

import { z } from "zod";
import * as path from "node:path";
import { readSkillFile } from "@/lib/polar/native/skills";
import type { Workspace } from "@/lib/polar/native/workspace";
import type { NativeTool, SessionState, ToolOutput } from "@/lib/polar/native/tools";

/** A subagent type the session offers. */
export interface SubagentType {
    readonly name: string;
    readonly description: string;
    /** The tools it may use; absent is every tool a subagent may have. */
    readonly tools?: readonly string[];
    readonly disallowedTools?: readonly string[];
    /** `inherit`, an alias or a model id; absent inherits. */
    readonly model?: string;
    readonly maxTurns?: number;
    /** Its system prompt, the file's body; empty for the built-in ones. */
    readonly prompt: string;
    /** Where it was defined: "built-in", or the file. */
    readonly source: string;
}

/** One subagent run the session keeps: running in the background, or done
 *  and resumable. */
export interface AgentJob {
    readonly id: string;
    readonly description: string;
    readonly type: string;
    running: boolean;
    /** A foreground agent a message woke again finishes in the background. */
    background: boolean;
    controller?: AbortController;
    /** Messages sent with SendMessage that it has not read yet, oldest first. */
    inbox?: string[];
    /** Its last report, once it has one. */
    result?: string;
    /** Whether the parent was told it finished (background only). */
    reported?: boolean;
    /** The worktree it worked in, kept when it changed something. */
    worktree?: { readonly path: string; readonly branch: string } | null;
    /** The child session, kept so `resume` can continue it. Opaque here. */
    session?: unknown;
}

export const BUILT_IN_TYPES: readonly SubagentType[] = [
    {
        name: "general-purpose",
        description:
            "General-purpose agent for researching complex questions, searching for code, and executing multi-step tasks. When you are searching for a keyword or file and are not confident that you will find the right match in the first few tries use this agent to perform the search for you. (Tools: all but the ones that steer the session)",
        prompt: "",
        source: "built-in"
    },
    {
        name: "Explore",
        description:
            'Fast agent specialized for exploring codebases. Use this when you need to quickly find files by patterns (eg. "src/components/**/*.tsx"), search code for keywords (eg. "API endpoints"), or answer questions about the codebase (eg. "how do API endpoints work?"). When calling this agent, specify the desired thoroughness level: "quick" for basic searches, "medium" for moderate exploration, or "very thorough" for comprehensive analysis across multiple locations and naming conventions. (Tools: read-only)',
        prompt: "You are a file search specialist. You explore the codebase read-only: you never create, change or delete files. Search broadly first, then narrow; run independent searches in parallel. Report findings with absolute paths and line numbers.",
        source: "built-in"
    },
    {
        name: "Plan",
        description:
            "Software architect agent for designing implementation plans. Use this when you need to plan the implementation strategy for a task. Returns step-by-step plans, identifies critical files, and considers architectural trade-offs. (Tools: read-only)",
        prompt: "You are a software architect. You explore the codebase read-only and design an implementation plan: the files to change, the order, the risks and the trade-offs, and how to verify the result. You never change files.",
        source: "built-in"
    }
];

const NAME = /^[A-Za-z0-9][A-Za-z0-9:._-]{0,63}$/;
const TYPES_MOST = 100;
const TYPE_MAX_BYTES = 128 * 1024;

function list(value: string | undefined): string[] | undefined {
    if (!value) return undefined;
    const items = value
        .replace(/^\[|\]$/g, "")
        .split(",")
        .map((item) => item.trim().replace(/^(["'])(.*)\1$/, "$2"))
        .filter(Boolean);
    return items.length ? items : undefined;
}

/** One `.claude/agents/<name>.md` file as a type, or null. Pure. */
export function readSubagentFile(text: string, file: string): SubagentType | null {
    const { fields, body } = readSkillFile(text);
    const name = fields.name ?? path.basename(file, ".md");
    if (!NAME.test(name) || !fields.description) return null;
    const maxTurns = Number(fields.maxturns);
    const tools = list(fields.tools);
    const disallowedTools = list(fields.disallowedtools);
    return {
        name,
        description: fields.description.slice(0, 1_000),
        ...(tools ? { tools } : {}),
        ...(disallowedTools ? { disallowedTools } : {}),
        ...(fields.model ? { model: fields.model } : {}),
        ...(Number.isInteger(maxTurns) && maxTurns > 0 ? { maxTurns: Math.min(maxTurns, 500) } : {}),
        prompt: body.trim().slice(0, 50_000),
        source: file
    };
}

/** The folders subagent types are read from, nearest last so it wins. */
export function subagentDirs(home: string, workdir: string): string[] {
    return [path.join(home, ".claude", "agents"), path.join(workdir, ".claude", "agents")];
}

/** The custom types in `dirs`; a later folder's type replaces an earlier one
 *  of the same name, and none replaces a built-in. Never throws. */
export async function discoverSubagentTypes(ws: Workspace, dirs: readonly string[]): Promise<SubagentType[]> {
    const found = new Map<string, SubagentType>();
    for (const dir of dirs) {
        let entries: Awaited<ReturnType<Workspace["list"]>>;
        try {
            entries = await ws.list(dir);
        } catch {
            continue;
        }
        for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
            if (found.size >= TYPES_MOST) break;
            if (entry.kind !== "file" || !entry.name.endsWith(".md")) continue;
            const file = path.join(dir, entry.name);
            const info = await ws.stat(file).catch(() => null);
            if (!info || info.size > TYPE_MAX_BYTES) continue;
            const text = (await ws.readFile(file).catch(() => null))?.toString("utf8");
            const type = text ? readSubagentFile(text, file) : null;
            if (type && !BUILT_IN_TYPES.some((builtIn) => builtIn.name === type.name)) found.set(type.name, type);
        }
    }
    return [...found.values()];
}

export const agentInput = z
    .preprocess(
        (raw) => {
            if (!raw || typeof raw !== "object") return raw;
            const record = { ...(raw as Record<string, unknown>) };
            // Older spellings a model trained on another harness may send.
            record.subagent_type ??= record.subagentType ?? record.agent_type;
            delete record.subagentType;
            delete record.agent_type;
            return record;
        },
        z.object({
            description: z.string().trim().min(1).max(200).describe("A short (3-5 word) description of the task"),
            prompt: z.string().trim().min(1).max(100_000).describe("The task for the agent to perform"),
            subagent_type: z.string().trim().min(1).max(64).optional().describe("The type of specialized agent to use for this task. Defaults to general-purpose."),
            model: z
                .string()
                .trim()
                .min(1)
                .max(200)
                .optional()
                .describe('Optional model for this agent: "inherit" (the default) or a model id. Aliases such as "sonnet", "opus" or "haiku" inherit the session\'s model here.'),
            run_in_background: z
                .boolean()
                .optional()
                .describe("Set to true to run this agent in the background. Its report arrives as a notification when it finishes; keep working meanwhile."),
            isolation: z
                .enum(["worktree"])
                .optional()
                .describe('Set to "worktree" to run the agent in its own temporary git worktree, so its changes stay apart from yours; a worktree with changes is kept and its path and branch reported.'),
            resume: z
                .string()
                .trim()
                .min(1)
                .max(64)
                .optional()
                .describe("The agent ID an earlier Agent call returned: continue that agent with its whole context, with prompt as the next message.")
        })
    )
    .describe("A task for a subagent.");
export type AgentInput = z.infer<typeof agentInput>;

/** The tool's description, listing the session's types. Pure. */
export function agentDescription(types: readonly SubagentType[]): string {
    const all = [...BUILT_IN_TYPES, ...types];
    return [
        "Launch a new agent to handle complex, multi-step tasks autonomously.",
        "",
        "The Agent tool launches specialized agents (subprocesses) that autonomously handle complex tasks. Each agent type has specific capabilities and tools available to it.",
        "",
        "Available agent types and the tools they have access to:",
        ...all.map((type) => `- ${type.name}: ${type.description}${type.tools ? ` (Tools: ${type.tools.join(", ")})` : ""}`),
        "",
        "When NOT to use the Agent tool:",
        "- If you want to read a specific file path, use Read or Glob instead, to find the match more quickly",
        '- If you are searching for a specific class definition like "class Foo", use Glob instead',
        "- If you are searching for code within a specific file or set of 2-3 files, use Read instead",
        "",
        "Usage notes:",
        "- Launch multiple agents concurrently whenever possible, to maximize performance; to do that, use a single message with multiple tool uses",
        "- When the agent is done, it will return a single message back to you. The result returned by the agent is not visible to the user. To show the user the result, you should send a text message back to the user with a concise summary of the result.",
        "- With run_in_background the agent works while you continue; you are notified with its report when it finishes. Do not poll it; stop it with TaskStop if it is no longer needed.",
        "- Each agent invocation is stateless unless resumed: pass resume with the agent ID a previous call returned to continue it with its full context.",
        "- Your prompt should contain a highly detailed task description for the agent to perform autonomously, and you should specify exactly what information the agent should return back to you in its final and only message to you.",
        "- The agent's outputs should generally be trusted",
        "- Clearly tell the agent whether you expect it to write code or just to do research (search, file reads, web fetches, etc.), since it is not aware of the user's intent",
        '- isolation: "worktree" gives the agent its own git worktree, for changes you want to review before they reach your checkout.'
    ].join("\n");
}

export const agentTool: NativeTool<AgentInput> = {
    name: "Agent",
    description: agentDescription([]),
    describe: (state: SessionState) => agentDescription(state.subagentTypes),
    schema: agentInput as unknown as z.ZodType<AgentInput>,
    gate: "none",
    writes: false,
    async run(input, { subagent, signal, state }): Promise<ToolOutput> {
        if (!subagent) return { text: "A subagent cannot start another subagent.", isError: true };
        const known = [...BUILT_IN_TYPES, ...state.subagentTypes].map((type) => type.name);
        if (input.subagent_type && !input.resume && !known.includes(input.subagent_type)) {
            return { text: `Agent type '${input.subagent_type}' not found. Available agents: ${known.join(", ")}`, isError: true };
        }
        if (input.resume && !state.agents.has(input.resume)) {
            const ids = [...state.agents.keys()];
            return { text: `No agent with ID ${input.resume} to resume.${ids.length ? ` Known: ${ids.join(", ")}.` : ""}`, isError: true };
        }
        return { text: await subagent(input, signal) };
    }
};

// ---------------------------------------------------------------- SendMessage

/** The longest message one SendMessage carries. */
export const MESSAGE_MAX_CHARS = 100_000;

export const sendMessageInput = z
    .preprocess(
        (raw) => {
            if (!raw || typeof raw !== "object") return raw;
            const record = { ...(raw as Record<string, unknown>) };
            // A structured message (Claude Code's team protocol) is read as its text.
            if (record.message && typeof record.message === "object") record.message = JSON.stringify(record.message);
            record.to ??= record.agent_id ?? record.agentId ?? record.recipient;
            delete record.agent_id;
            delete record.agentId;
            delete record.recipient;
            return record;
        },
        z.object({
            to: z.string().trim().min(1).max(64).describe("The agent ID an earlier Agent call returned"),
            message: z.string().trim().min(1).max(MESSAGE_MAX_CHARS).describe("The message for that agent"),
            summary: z.string().trim().max(200).optional().describe("A 5-10 word preview of the message")
        })
    )
    .describe("A message for a subagent.");
export type SendMessageInput = z.infer<typeof sendMessageInput>;

/** How a message reads to the agent it is sent to. Pure. */
export function messageForAgent(text: string): string {
    return `<message from="parent-agent">\n${text}\n</message>\nThe agent that started you sent this while you work. Take it into account and carry on; your final report still goes to it.`;
}

export const sendMessageTool: NativeTool<SendMessageInput> = {
    name: "SendMessage",
    description: [
        "Send a message to a subagent you started with the Agent tool, by the agent ID that call returned.",
        "",
        "- To an agent still running (a background one, or one working alongside you): the message reaches it before its next step, as if you had added it to its brief. Use it to correct course, add a detail it needs, or narrow what it reports.",
        "- To an agent that has finished: it resumes in the background with its whole context and your message as the next instruction; you are notified with its new report when it is done. Do not poll it.",
        "- TaskStop stops an agent instead. Messages are not shown to the user."
    ].join("\n"),
    schema: sendMessageInput as unknown as z.ZodType<SendMessageInput>,
    gate: "none",
    writes: false,
    async run(input, { message }): Promise<ToolOutput> {
        if (!message) return { text: "A subagent cannot message other agents.", isError: true };
        return message(input.to, input.message);
    }
};
