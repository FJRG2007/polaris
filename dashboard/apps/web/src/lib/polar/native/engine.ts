/**
 * Polar's native session engine: the agent loop a Polar Code session runs on
 * when it does not need an external CLI.
 *
 * One `NativeSession` per session. A turn sends the conversation to the model
 * with the tools declared but not executed by the SDK, so every call passes
 * through here: the permission gate (plan mode, the session's standing grants,
 * a prompt on the session page through the hook route), the tool itself, the
 * hook events Polaris reads for status, and the Claude-shaped transcript the
 * history rows are decoded from. The loop owns interruption (the turn's
 * signal), the model change (`setModel`), the permission mode (`setMode`) and
 * compaction (automatic above a budget, or `compact()` for /compact).
 *
 * Subagents follow the same sizing as Chat (`subagents/sizing.ts`): each
 * prompt is read for a ceiling the person typed ("use at most 5 agents"),
 * which Task starts past it are refused with; the size guideline is a line of
 * the system prompt; and Task calls the model makes together run at most
 * `maxAgents` at a time rather than all at once.
 *
 * Tool results that carry images (Read of an image or a PDF, an MCP server's
 * answer) are followed by a user message holding them, the one place every
 * provider takes an image. Background watches (`monitor.ts`) hand their new
 * events in before each model call, and a turn that would end with one still
 * armed waits for its next event instead.
 *
 * The model is any AI SDK `LanguageModel`: in a session it is Polaris's own
 * compatible API, so the router picks keys and fallbacks for any provider; in
 * a test it is a scripted mock. `wire` says which of its wires the model
 * speaks (`model-wire.ts`): on the Anthropic one the system prompt and the
 * newest message carry cache breakpoints, so each step reads the unchanged
 * prefix from the provider's cache; on both the session's effort travels as
 * the wire's own parameter.
 *
 * As Claude Code does: calls that only read run together in the order the
 * model gave them, the rest one by one; the reasoning of earlier turns is
 * not sent back (`reasoning-replay.ts` has why); background commands and
 * subagents report when they end; a turn can be rewound with the files it
 * changed (`rewind`); and `/btw` asks the conversation a side question that
 * stays out of it.
 */

import { classifyActionRisk } from "@/lib/agents/action-risk";
import { withPairedToolCalls } from "@/lib/polar/tool-pairing";
import { randomUUID } from "node:crypto";
import { nativeSystemPrompt, type PromptEnvironment } from "@/lib/polar/native/prompt";
import { readDecision, type HookPayload, type HookSink } from "@/lib/polar/native/hooks";
import type { UserHooks } from "@/lib/polar/native/user-hooks";
import type { HookEvent } from "@/lib/polar/user-hooks/schema";
import {
    NO_OUTCOME,
    postToolText,
    promptWithContext,
    type HookOutcome
} from "@/lib/polar/user-hooks/outcome";
import { generateText, tool, type LanguageModel, type ModelMessage, type ToolSet } from "ai";
import type { WebClient } from "@/lib/polar/native/web";
import { drainMonitors, monitorsArmed } from "@/lib/polar/native/monitor";
import { LoopGuard } from "@/lib/polar/native/loop-guard";
import { stepLimitText } from "@/lib/polar/turn-stops";
import type { CheckpointStore } from "@/lib/polar/native/checkpoint-store";
import { HUNK_TEXT_MOST } from "@/lib/polar/hunks";
import {
    NATIVE_TOOLS,
    TOOL_ALIASES,
    confinedPath,
    drainShells,
    sessionState,
    stopAllBackground,
    subagentTools,
    toolsFor,
    type NativeTool,
    type PermissionMode,
    type SessionState,
    type TaskInput,
    type ToolOutput
} from "@/lib/polar/native/tools";
import {
    BUILT_IN_TYPES,
    messageForAgent,
    type AgentJob,
    type SubagentType
} from "@/lib/polar/native/agent-tool";
import {
    createWorktree,
    removeWorktree,
    worktreeName,
    worktreeWork
} from "@/lib/polar/native/worktree";
import { deferredTools, toolSearchTool } from "@/lib/polar/native/tool-search";
import {
    cacheMarked,
    callOptions,
    contextWindowFor,
    isContextOverflow,
    wireFor,
    withoutEarlierReasoning,
    type EffortLevel,
    type ModelWire
} from "@/lib/polar/native/model-wire";
import { WINDOW_HEADER } from "@/lib/polar/router/headers";
import { patienceFor, pause } from "@/lib/polar/native/patience";
import type { PathRule } from "@/lib/polar/native/rules";
import type { Workspace } from "@/lib/polar/native/workspace";
import {
    TranscriptWriter,
    type TranscriptBlock,
    type TranscriptBlockToolResult
} from "@/lib/polar/native/transcript";
import {
    AGENTS_AT_ONCE_DEFAULT,
    budgetPromptLine,
    effectiveBudget,
    sizeCapSentence,
    type AgentBudget,
    type WorkflowSize
} from "@/lib/polar/subagents/sizing";

/** At most `size` holders at once; the rest wait their turn in order. */
/** A job's unread messages as one text for its next step, emptied; null
 *  when none waits. */
export function takeInbox(job: Pick<AgentJob, "inbox">): string | null {
    const waiting = job.inbox?.splice(0) ?? [];
    return waiting.length ? waiting.map(messageForAgent).join("\n\n") : null;
}

export class Semaphore {
    private active = 0;
    private readonly waiting: (() => void)[] = [];

    constructor(private readonly size: number) {}

    /** Resolves with the release once a place is free; rejects if `signal`
     *  aborts while it waits. */
    async acquire(signal?: AbortSignal): Promise<() => void> {
        if (this.active >= this.size) {
            await new Promise<void>((resolve, reject) => {
                const go = () => {
                    signal?.removeEventListener("abort", stop);
                    resolve();
                };
                const stop = () => {
                    const index = this.waiting.indexOf(go);
                    if (index >= 0) this.waiting.splice(index, 1);
                    reject(signal?.reason ?? new Error("aborted"));
                };
                if (signal?.aborted) return stop();
                signal?.addEventListener("abort", stop, { once: true });
                this.waiting.push(go);
            });
        }
        this.active += 1;
        let released = false;
        return () => {
            if (released) return;
            released = true;
            this.active -= 1;
            this.waiting.shift()?.();
        };
    }
}

/** Model calls in one turn before it stops and says so. */
export const NATIVE_MAX_STEPS = 200;
/** A subagent's ceiling. */
export const SUBAGENT_MAX_STEPS = 60;
/** Times in a row a Stop hook may keep a turn going (Claude Code's cap). */
export const STOP_BLOCK_CAP = 8;
/** The conversation size, in characters of its JSON, that triggers compaction
 *  when the model's context window is not known. */
export const COMPACT_AT_CHARS = 600_000;
/** With a known window: compact once a step's input passes this share of it,
 *  leaving room for the summary and the next answers. */
export const COMPACT_AT_SHARE = 0.85;
/** The files one checkpoint keeps the earlier contents of, and their size. */
export const CHECKPOINT_FILE_MOST_BYTES = 5 * 1024 * 1024;
export const CHECKPOINTS_MOST_BYTES = 64 * 1024 * 1024;
/** Turns a session keeps checkpoints for. */
export const CHECKPOINTS_MOST = 50;
/** The tools whose changes a checkpoint can undo: Claude Code's own list.
 *  A shell command's changes are not tracked. */
const CHECKPOINTED_TOOLS: Readonly<Record<string, string>> = {
    Write: "file_path",
    Edit: "file_path",
    NotebookEdit: "notebook_path"
};
/** How often a turn waiting on a watch looks for its next event. */
export const MONITOR_POLL_MS = 500;

/** What `/rewind` can go back to: a prompt, with the conversation's length
 *  before it and the earlier contents of every file its turn changed (null:
 *  the file did not exist). */
export interface Checkpoint {
    readonly prompt: string;
    readonly at: number;
    readonly messages: number;
    readonly files: Map<string, Buffer | null>;
}

/** Tokens and steps spent, for /cost and /context. */
export interface SessionUsage {
    inputTokens: number;
    outputTokens: number;
    cachedInputTokens: number;
    reasoningTokens: number;
    steps: number;
    /** The input of the newest step: what the conversation weighs now. */
    lastInputTokens: number;
}

/** Characters of the person's latest request kept word for word through a
 *  compaction. */
const REQUEST_KEPT_CHARS = 20_000;
/** Share of the window the conversation must grow by, after one compaction,
 *  before the next: a system prompt and tools that fill the threshold on their
 *  own would otherwise compact on every step. */
const COMPACT_AGAIN_SHARE = 0.05;
/** Rough characters per token, for a conversation no answer has measured. */
const CHARS_PER_TOKEN = 4;

const SUMMARY_PROMPT = [
    "Summarize this conversation so the work can continue from the summary alone.",
    "Keep: the user's requests and constraints in their own words, decisions made, files read and changed with what changed,",
    "commands run and their outcomes, errors and how they were fixed, the current task list, and exactly what remains to do next.",
    "Be specific: paths, names, commands. Do not add anything that did not happen.",
    "Answer with the summary as text and nothing else: do not call any tool."
].join(" ");

export interface NativeSessionOptions {
    readonly sessionId: string;
    readonly ws: Workspace;
    readonly model: LanguageModel;
    readonly modelName: string;
    readonly hooks: HookSink;
    /** Receives one JSONL line per transcript record. */
    readonly writeTranscript: (line: string) => void;
    readonly transcriptPath: string;
    readonly environment: Omit<PromptEnvironment, "cwd" | "model" | "planMode">;
    readonly mode?: PermissionMode;
    readonly maxSteps?: number;
    /** Messages the person handed into the running turn from outside this
     *  process (the runner's steer folder), as one text, or null; read
     *  before each model call of a top-level turn. */
    readonly steerInbox?: () => string | null;
    /** Where the file checkpoints outlive the process (`checkpoint-store.ts`);
     *  absent keeps them in memory only. */
    readonly checkpointStore?: CheckpointStore;
    readonly compactAtChars?: number;
    readonly maxOutputTokens?: number;
    /** For a subagent: its tools, its sidechain transcript, no further Task. */
    readonly child?: {
        readonly tools: readonly NativeTool<never>[];
        readonly agentId: string;
        readonly agentType?: string;
        /** The messages its parent sent it (SendMessage) since the last
         *  look, as one text, or null: read before each model call. */
        readonly inbox?: () => string | null;
    };
    /** The person's custom tools (`custom-tools.ts`), beside the built-in ones. */
    readonly customTools?: readonly NativeTool<never>[];
    /** The person's size guideline; null or absent is the default. */
    readonly workflowSize?: WorkflowSize | null;
    /** Most subagents running at once; absent is the default. */
    readonly maxAgents?: number;
    /** The person's own hooks (`user-hooks.ts`), run in this sandbox. */
    readonly userHooks?: UserHooks;
    /** Where a hook's warning or failure is told to the person. */
    readonly onHookNotice?: (line: string) => void;
    /** Waits between tries of a busy model (`patience.ts`); replaced in tests. */
    readonly pause?: (ms: number, signal: AbortSignal) => Promise<void>;
    /** Polaris's web route for WebFetch and WebSearch; absent, both say so. */
    readonly web?: WebClient;
    /** Which wire the model speaks; absent is the OpenAI-compatible one. */
    readonly wire?: ModelWire;
    /** The session's reasoning effort; absent is the model's default. */
    readonly effort?: EffortLevel | null;
    /** The model's context window in tokens, when known. */
    readonly contextWindow?: number | null;
    /** A model by id, for an Agent call or a subagent type that names one;
     *  null when it cannot be had, and the session's model runs instead. */
    readonly modelFor?: (name: string) => LanguageModel | null;
    /** The model a subagent type runs on when neither the call nor the type
     *  names one (the "Subagent models" setting); absent keeps the session's. */
    readonly roleModels?: Readonly<Record<string, string>>;
    /** The custom subagent types (`agent-tool.ts`). */
    readonly subagentTypes?: readonly SubagentType[];
    /** Folders added beside the workspace, and read-only ones. */
    readonly dirs?: readonly string[];
    readonly readRoots?: readonly string[];
    /** Path-scoped rules, handed to the model when a matching file is read. */
    readonly pathRules?: readonly PathRule[];
    /** A one-turn run: background commands get a time limit. */
    readonly unattended?: boolean;
    /** The output style's instructions (`/output-style`), if any. */
    readonly outputStyle?: { readonly name: string; readonly prompt: string } | null;
    /** A subagent type's own system prompt, beside the base one. */
    readonly agentPrompt?: string;
    /** Read git's state at the start for the system prompt. Off where every
     *  command would show in an editor's terminal (ACP) and in tests. */
    readonly gitSnapshot?: boolean;
}

export interface TurnResult {
    readonly text: string;
    readonly interrupted: boolean;
    readonly stepLimit: boolean;
    readonly steps: number;
    /** A UserPromptSubmit hook refused the prompt: its reason. */
    readonly blocked?: string;
    /** The loop guard stopped the turn (`loop-guard.ts`): the sentence why. */
    readonly loop?: string;
}

/** A conversation as plain text: who said what, and each tool call and
 *  result in a line or two. For /export and a rewound transcript. Pure. */
export function conversationText(messages: readonly ModelMessage[], resultChars = 500): string {
    const lines: string[] = [];
    const clip = (text: string, max: number) =>
        text.length > max ? `${text.slice(0, max)}...` : text;
    for (const message of messages) {
        if (typeof message.content === "string") {
            lines.push(`${message.role === "user" ? "> " : ""}${message.content}`);
            continue;
        }
        for (const part of message.content as readonly {
            type: string;
            text?: string;
            toolName?: string;
            input?: unknown;
            output?: { value?: unknown };
        }[]) {
            if (part.type === "text" && part.text?.trim())
                lines.push(message.role === "user" ? `> ${part.text}` : part.text);
            else if (part.type === "tool-call")
                lines.push(`[${part.toolName}] ${clip(JSON.stringify(part.input ?? {}), 300)}`);
            else if (part.type === "tool-result")
                lines.push(`  -> ${clip(String(part.output?.value ?? ""), resultChars)}`);
        }
        lines.push("");
    }
    return lines.join("\n").trim();
}

export class NativeSession {
    readonly state: SessionState;
    private messages: ModelMessage[] = [];
    private model: LanguageModel;
    private modelName: string;
    private readonly allowed = new Set<string>();
    private readonly transcript: TranscriptWriter;
    /** What the prompt being answered allows, and how many it started. */
    private budget: AgentBudget | null = null;
    private started = 0;
    private readonly agentSlots: Semaphore;
    /** What SessionStart hooks added, kept in the system prompt. */
    private hookContext: string[] = [];
    /** A hook's `continue: false`: the turn ends with this. */
    private halt: string | null = null;
    /** Watch events found while a turn waited, for its next step. */
    private pendingEvents: string | null = null;
    /** Messages the person sent into the running turn (`steer`), oldest first. */
    private steered: string[] = [];
    /** Whether a turn is running now, so a steer has one to join. */
    private running = false;
    /** One per prompt, newest last (`rewind`). */
    private readonly checkpoints: Checkpoint[] = [];
    private checkpointBytes = 0;
    /** Where in `messages` the turn being answered started. */
    private turnStart = 0;
    /** The prompt being answered, kept word for word through a compaction. */
    private request = "";
    /** The step input an automatic compaction last left, or gave up at, in
     *  tokens; null right after one, until a step measures it. */
    private compactFloor: number | null = 0;
    /** How long the conversation was, in characters, when an automatic
     *  compaction last gave up; 0 when none did. Read while no answer has
     *  measured it or the model's window is unknown. */
    private compactFloorChars = 0;
    private effort: EffortLevel | null;
    private wire: ModelWire;
    private contextWindow: number | null;
    private outputStyle: { readonly name: string; readonly prompt: string } | null;
    private compactInstructions = "";
    /** Git's state when the session started, for the system prompt. */
    private gitSnapshot: string | null = null;
    readonly usage: SessionUsage = {
        inputTokens: 0,
        outputTokens: 0,
        cachedInputTokens: 0,
        reasoningTokens: 0,
        steps: 0,
        lastInputTokens: 0
    };

    constructor(private readonly options: NativeSessionOptions) {
        this.state = sessionState(options.ws.root, options.mode ?? "default");
        this.state.dirs.push(...(options.dirs ?? []));
        this.state.readRoots.push(...(options.readRoots ?? []));
        this.state.pathRules.push(...(options.pathRules ?? []));
        this.state.subagentTypes = options.subagentTypes ?? [];
        if (options.unattended) this.state.backgroundLimitMs = 10 * 60_000;
        for (const memory of options.environment.memory)
            if (memory.path) this.state.memoryLoaded.add(memory.path);
        this.effort = options.effort ?? null;
        this.wire = options.wire ?? "openai-compatible";
        this.outputStyle = options.outputStyle ?? null;
        this.contextWindow = options.contextWindow ?? null;
        this.model = options.model;
        this.modelName = options.modelName;
        this.transcript = new TranscriptWriter(
            options.sessionId,
            () => this.state.cwd,
            options.writeTranscript,
            Boolean(options.child)
        );
        this.agentSlots = new Semaphore(Math.max(1, options.maxAgents ?? AGENTS_AT_ONCE_DEFAULT));
        if (options.checkpointStore && !options.child) {
            this.checkpoints.push(...options.checkpointStore.load().slice(-CHECKPOINTS_MOST));
            this.checkpointBytes = this.keptBytes();
        }
    }

    private keptBytes(): number {
        return this.checkpoints.reduce(
            (sum, entry) =>
                sum +
                [...entry.files.values()].reduce((size, buffer) => size + (buffer?.length ?? 0), 0),
            0
        );
    }

    /** The checkpoints written where the next process reads them. */
    private persistCheckpoints(): void {
        if (!this.options.child) this.options.checkpointStore?.save(this.checkpoints);
    }

    /** The conversation as the model reads it; for tests and resume. */
    history(): readonly ModelMessage[] {
        return this.messages;
    }

    /** Continues a conversation read back from a transcript (`resume.ts`). */
    restore(messages: readonly ModelMessage[]): void {
        // A transcript cut off mid-tool holds a call with no result.
        this.messages = withPairedToolCalls([...messages]);
    }

    /** A new model; its wire follows its name where the session was given
     *  a wire to begin with (`launch.ts`), and so does its context window. */
    setModel(model: LanguageModel, name: string): void {
        this.model = model;
        this.modelName = name;
        if (this.options.wire) this.wire = wireFor(name);
        if (this.options.contextWindow !== undefined) this.contextWindow = contextWindowFor(name);
        this.usage.lastInputTokens = 0;
        this.compactFloor = 0;
        this.compactFloorChars = 0;
    }

    /** The model the session answers with now. */
    currentModel(): string {
        return this.modelName;
    }

    setMode(mode: PermissionMode): void {
        if (mode === "plan" && this.state.mode !== "plan")
            this.state.modeBeforePlan = this.state.mode;
        this.state.mode = mode;
    }

    setEffort(effort: EffortLevel | null): void {
        this.effort = effort;
    }

    /** The model's context window in tokens, when known. */
    contextLimit(): number | null {
        return this.contextWindow;
    }

    /** The output style from the next step on (`/output-style`). */
    setOutputStyle(style: { readonly name: string; readonly prompt: string } | null): void {
        this.outputStyle = style && style.prompt ? style : null;
    }

    get currentEffort(): EffortLevel | null {
        return this.effort;
    }

    /** The standing "always allow" grants, for /permissions. */
    grants(): readonly string[] {
        return [...this.allowed].sort();
    }

    /** Forgets one grant, or all of them. */
    revoke(name: string | null): number {
        if (name === null) {
            const count = this.allowed.size;
            this.allowed.clear();
            return count;
        }
        return this.allowed.delete(name) ? 1 : 0;
    }

    /** Every tool the session has, deferred ones included. */
    allTools(): readonly NativeTool<never>[] {
        return toolsFor(
            this.options.child?.tools ?? [...NATIVE_TOOLS, ...(this.options.customTools ?? [])],
            this.options.ws.platform
        );
    }

    /** The tools left out of every request until ToolSearch loads them. */
    private deferred(): NativeTool<never>[] {
        return this.options.child ? [] : deferredTools(this.allTools());
    }

    private tools(): readonly NativeTool<never>[] {
        const all = this.allTools();
        const deferred = new Set(this.deferred().map((entry) => entry.name));
        if (deferred.size === 0) return all;
        return [
            ...all.filter(
                (entry) => !deferred.has(entry.name) || this.state.loadedTools.has(entry.name)
            ),
            toolSearchTool as unknown as NativeTool<never>
        ];
    }

    private toolSet(): ToolSet {
        return Object.fromEntries(
            // Declared without `execute`: every call comes back here to be gated
            // and run. The schema's type is erased; `runCall` parses the input.
            this.tools().map((entry) => [
                entry.name,
                tool({
                    description: entry.describe?.(this.state) ?? entry.description,
                    inputSchema: (entry.declared ?? entry.schema) as never
                } as never)
            ])
        ) as ToolSet;
    }

    /** The calls the model makes are resolved by name; an older name still works. */
    private toolNamed(
        name: string,
        byName: ReadonlyMap<string, NativeTool<never>>
    ): NativeTool<never> | undefined {
        return byName.get(name) ?? byName.get(TOOL_ALIASES[name] ?? "");
    }

    private base(event: string): HookPayload {
        return {
            hook_event_name: event,
            session_id: this.options.sessionId,
            transcript_path: this.options.transcriptPath,
            cwd: this.state.cwd,
            permission_mode: this.state.mode
        };
    }

    /** Runs the person's hooks for one event; a hook never ends the turn by failing. */
    private async userHook(
        event: HookEvent,
        extra: Record<string, unknown>,
        signal: AbortSignal
    ): Promise<HookOutcome> {
        if (!this.options.userHooks) return NO_OUTCOME;
        const child = this.options.child;
        const outcome = await this.options.userHooks.run(
            event,
            {
                ...this.base(event),
                ...(child
                    ? { agent_id: child.agentId, agent_type: child.agentType ?? "general-purpose" }
                    : {}),
                ...extra
            },
            signal
        );
        for (const notice of outcome.notices)
            this.options.onHookNotice?.(`${event} hook: ${notice}`);
        if (outcome.halt !== null) this.halt = outcome.halt;
        return outcome;
    }

    private systemPrompt(memory: PromptEnvironment["memory"]): string {
        const base = nativeSystemPrompt({
            ...this.options.environment,
            memory,
            cwd: this.state.cwd,
            model: this.modelName,
            planMode: this.state.mode === "plan",
            gitStatus: this.gitSnapshot,
            additionalDirs: this.state.dirs,
            deferredTools: this.deferred()
                .filter((entry) => !this.state.loadedTools.has(entry.name))
                .map((entry) => entry.name),
            worktree: this.state.worktree
                ? `${this.state.worktree.path} (branch ${this.state.worktree.branch})`
                : null,
            outputStyle: this.outputStyle,
            subagent: Boolean(this.options.child),
            agentPrompt: this.options.agentPrompt ?? null
        });
        const line = this.budget && !this.options.child ? budgetPromptLine(this.budget) : "";
        return [base, line, ...this.hookContext].filter(Boolean).join("\n\n");
    }

    /** Git's branch, status and recent commits, once, as Claude Code
     *  snapshots them at the start. Null outside a repository. */
    private async snapshotGit(): Promise<string | null> {
        const run = async (args: string[]) => {
            const result = await this.options.ws
                .exec(["git", ...args], { cwd: this.state.cwd, timeoutMs: 10_000 })
                .catch(() => null);
            return result && result.code === 0 ? result.stdout.trim() : null;
        };
        const branch = await run(["rev-parse", "--abbrev-ref", "HEAD"]);
        if (branch === null) return null;
        const [status, log, main] = await Promise.all([
            run(["status", "--short"]),
            run(["log", "--oneline", "-n", "5"]),
            run(["symbolic-ref", "--short", "refs/remotes/origin/HEAD"])
        ]);
        const lines = (status ?? "").split("\n").filter(Boolean);
        const shown =
            lines.length > 40
                ? [...lines.slice(0, 40), `... and ${lines.length - 40} more`]
                : lines;
        return [
            "This is the git status at the start of the conversation. Note that this status is a snapshot in time, and will not update during the conversation.",
            `Current branch: ${branch}`,
            main
                ? `Main branch (you will usually use this for PRs): ${main.replace(/^origin\//, "")}`
                : "",
            "",
            `Status:\n${shown.length ? shown.join("\n") : "(clean)"}`,
            "",
            `Recent commits:\n${log || "(none)"}`
        ]
            .filter((line, index) => line !== "" || index > 2)
            .join("\n");
    }

    /** Tells Polaris the session is up and where its transcript is. */
    async start(source: "startup" | "resume" = "startup"): Promise<void> {
        if (!this.options.child && this.options.gitSnapshot)
            this.gitSnapshot = await this.snapshotGit().catch(() => null);
        await this.options.hooks.event({ ...this.base("SessionStart"), source });
        const started = await this.userHook(
            "SessionStart",
            { source, model: this.modelName },
            AbortSignal.timeout(660_000)
        );
        this.hookContext = [...started.context];
    }

    /** The session is ending: the person's SessionEnd hooks hear why. */
    async end(reason: "prompt_input_exit" | "other" = "other"): Promise<void> {
        stopAllBackground(this.state);
        await this.userHook("SessionEnd", { reason }, AbortSignal.timeout(61_000)).catch(
            () => undefined
        );
    }

    /** What background work reported while no turn was running: ended
     *  commands and finished background subagents, as one message, or null.
     *  The prompt loop runs it as a turn when the session is idle. */
    idleNotifications(): string | null {
        return [drainShells(this.state), this.drainAgents()].filter(Boolean).join("\n\n") || null;
    }

    /** Whether a background command or subagent is still running. */
    backgroundRunning(): boolean {
        return (
            [...this.state.shells.values()].some((job) => job.process.running()) ||
            [...this.state.agents.values()].some((job) => job.running && job.background)
        );
    }

    private drainAgents(): string | null {
        const lines: string[] = [];
        for (const job of this.state.agents.values()) {
            if (!job.background || job.running || job.reported) continue;
            job.reported = true;
            const where = job.worktree
                ? `\nIts changes are in the worktree ${job.worktree.path} (branch ${job.worktree.branch}).`
                : "";
            lines.push(
                `<task-notification>\nThe background agent "${job.description}" (${job.id}) finished. Its report:\n\n${job.result ?? "(no report)"}${where}\n</task-notification>`
            );
        }
        return lines.length ? lines.join("\n\n") : null;
    }

    /**
     * A message from the person into the turn that is running, read by the
     * model at its next step instead of waiting for the turn to end. False
     * when no turn is running, so the caller sends it as a prompt instead.
     */
    steer(text: string): boolean {
        const said = text.trim();
        if (!this.running || this.options.child || !said) return false;
        this.steered.push(said);
        return true;
    }

    /** The steered messages as one text for the next step, emptied; null when none waits. */
    private takeSteered(): string | null {
        this.readSteerInbox();
        const waiting = this.steered.splice(0);
        if (waiting.length === 0) return null;
        for (const said of waiting) this.transcript.user(said);
        return waiting.join("\n\n");
    }

    private readSteerInbox(): void {
        if (this.options.child) return;
        const said = this.options.steerInbox?.()?.trim();
        if (said) this.steered.push(said);
    }

    /** Every prompt the session can rewind to, oldest first. */
    rewindPoints(): readonly {
        readonly index: number;
        readonly prompt: string;
        readonly at: number;
        readonly files: number;
    }[] {
        return this.checkpoints.map((point, index) => ({
            index,
            prompt: point.prompt,
            at: point.at,
            files: point.files.size
        }));
    }

    /**
     * Goes back to before prompt `index`: the conversation (when
     * `conversation`), and the files every turn since changed with Write,
     * Edit or NotebookEdit (when `code`), newest first, so each file ends as
     * it was. Answers the files restored. Shell changes are not undone.
     */
    async rewind(
        index: number,
        { code, conversation }: { code: boolean; conversation: boolean }
    ): Promise<{ restored: string[]; failed: string[] }> {
        const point = this.checkpoints[index];
        if (!point) throw new Error(`There is no checkpoint ${index}.`);
        const restored: string[] = [];
        const failed: string[] = [];
        if (code) {
            const earliest = new Map<string, Buffer | null>();
            for (const later of this.checkpoints.slice(index).reverse())
                for (const [file, before] of later.files) earliest.set(file, before);
            for (const [file, before] of earliest) {
                try {
                    if (before === null) await this.removeFile(file);
                    else await this.options.ws.writeFile(file, before.toString("utf8"));
                    this.state.read.delete(file);
                    restored.push(file);
                } catch {
                    failed.push(file);
                }
            }
        }
        if (conversation) {
            this.messages = withPairedToolCalls(this.messages.slice(0, point.messages));
            this.compactFloorChars = 0;
            this.checkpoints.splice(index);
            this.checkpointBytes = this.checkpoints.reduce(
                (sum, entry) =>
                    sum +
                    [...entry.files.values()].reduce(
                        (size, buffer) => size + (buffer?.length ?? 0),
                        0
                    ),
                0
            );
            // A resume reads from the last boundary on: the kept turns, as text.
            this.transcript.compacted(
                `This session continues from an earlier conversation that was rewound to before "${point.prompt.slice(0, 200)}". What came before, as it stood:\n\n${conversationText(this.messages).slice(-100_000)}`
            );
        } else if (code) {
            for (const later of this.checkpoints.slice(index)) later.files.clear();
            this.checkpointBytes = this.keptBytes();
        }
        if (code || conversation) this.persistCheckpoints();
        return { restored, failed };
    }

    private async removeFile(file: string): Promise<void> {
        const result = await this.options.ws.exec(
            this.options.ws.platform === "win32"
                ? ["cmd", "/c", "del", "/f", "/q", file]
                : ["rm", "-f", "--", file],
            { timeoutMs: 10_000 }
        );
        if (result.code !== 0) throw new Error(result.stderr);
    }

    /** Keeps what a file held before this turn first changed it. */
    private async remember(name: string, input: Record<string, unknown>): Promise<void> {
        const point = this.checkpoints.at(-1);
        const field = CHECKPOINTED_TOOLS[name];
        if (!point || !field || typeof input[field] !== "string") return;
        const where = await confinedPath(
            this.options.ws,
            this.state,
            input[field] as string,
            "write"
        );
        if ("error" in where || point.files.has(where.path)) return;
        const info = await this.options.ws.stat(where.path);
        if (
            info &&
            (info.kind !== "file" ||
                info.size > CHECKPOINT_FILE_MOST_BYTES ||
                this.checkpointBytes + info.size > CHECKPOINTS_MOST_BYTES)
        )
            return;
        const before = info ? await this.options.ws.readFile(where.path).catch(() => null) : null;
        if (info && !before) return;
        point.files.set(where.path, before);
        this.checkpointBytes += before?.length ?? 0;
        this.persistCheckpoints();
    }

    /**
     * A side question about the conversation (`/btw`): answered from what the
     * conversation holds, with no tools, and kept out of it.
     */
    async btw(question: string, signal: AbortSignal): Promise<string> {
        const result = await generateText({
            model: this.model,
            system: `${this.systemPrompt(this.options.environment.memory)}\n\n# Side question\nThe user is asking a quick side question while the work goes on. Answer it briefly from what the conversation already holds; you cannot use tools for this answer, and it does not become part of the conversation.`,
            messages: [
                ...withoutEarlierReasoning(this.messages, this.messages.length),
                { role: "user", content: question }
            ],
            maxRetries: 0,
            abortSignal: signal,
            ...this.stepOptions()
        });
        this.countUsage(result.usage, false);
        return result.text.trim();
    }

    /** The provider options of one step: the effort, and cache markers on the
     *  Anthropic wire. */
    private stepOptions(): { providerOptions?: Record<string, Record<string, never>> } {
        const options = callOptions(this.wire, this.effort);
        return options ? { providerOptions: options as never } : {};
    }

    /** `conversation` is false for a call beside it, whose size says nothing
     *  about how full the conversation is. */
    private countUsage(
        usage:
            | {
                  inputTokens?: number;
                  outputTokens?: number;
                  cachedInputTokens?: number;
                  reasoningTokens?: number;
                  inputTokenDetails?: { cacheReadTokens?: number };
                  outputTokenDetails?: { reasoningTokens?: number };
              }
            | undefined,
        conversation = true
    ): void {
        if (!usage) return;
        const input = usage.inputTokens ?? 0;
        this.usage.inputTokens += input;
        this.usage.outputTokens += usage.outputTokens ?? 0;
        this.usage.cachedInputTokens +=
            usage.inputTokenDetails?.cacheReadTokens ?? usage.cachedInputTokens ?? 0;
        this.usage.reasoningTokens +=
            usage.outputTokenDetails?.reasoningTokens ?? usage.reasoningTokens ?? 0;
        this.usage.steps += 1;
        if (!conversation || input <= 0) return;
        this.usage.lastInputTokens = input;
        this.compactFloor ??= input;
    }

    /** A model call, asked again after a wait while the model is only busy. */
    private async patiently<T>(call: () => Promise<T>, signal: AbortSignal): Promise<T> {
        for (let tried = 0; ; tried++) {
            try {
                return await call();
            } catch (error) {
                const wait = signal.aborted ? null : patienceFor(error, tried);
                if (wait === null) throw error;
                this.options.onHookNotice?.(
                    `the model is busy, trying again in ${Math.round(wait / 1000)} s`
                );
                await (this.options.pause ?? pause)(wait, signal);
            }
        }
    }

    /** Compacts before a step that is due for it. One that fails leaves the
     *  conversation as it was: the step may still fit, and when it does not
     *  its own answer says so. */
    private async compactAhead(signal: AbortSignal): Promise<void> {
        try {
            await this.compact(signal, "auto");
        } catch (error) {
            if (signal.aborted) throw error;
            this.holdCompaction();
            this.options.onHookNotice?.(
                `the conversation was not compacted: ${error instanceof Error ? error.message : "the model gave no summary"}`
            );
        }
    }

    /** Leaves the next automatic compaction until the conversation has grown. */
    private holdCompaction(): void {
        this.compactFloor = this.usage.lastInputTokens || null;
        this.compactFloorChars = JSON.stringify(this.messages).length;
    }

    /** Whether the conversation is due for compaction before the next step. */
    private dueForCompaction(): boolean {
        const window = this.contextWindow;
        const measured = this.usage.lastInputTokens;
        if (window && measured > 0) {
            const floor = this.compactFloor ?? 0;
            return (
                measured > window * COMPACT_AT_SHARE &&
                (floor === 0 || measured > floor + window * COMPACT_AGAIN_SHARE)
            );
        }
        // Nothing measured yet: a conversation just reopened, or handed to a
        // model with a smaller window.
        const length = JSON.stringify(this.messages).length;
        const most = window
            ? window * COMPACT_AT_SHARE * CHARS_PER_TOKEN
            : (this.options.compactAtChars ?? COMPACT_AT_CHARS);
        return (
            length > most &&
            (this.compactFloorChars === 0 ||
                length > this.compactFloorChars + most * COMPACT_AGAIN_SHARE)
        );
    }

    /** One user turn, to its end, an interruption, the step ceiling or the
     *  loop guard. */
    async turn(prompt: string, signal: AbortSignal): Promise<TurnResult> {
        try {
            return await this.runTurn(prompt, signal);
        } finally {
            if (!this.options.child) this.running = false;
        }
    }

    /** Messages steered in too late for the turn that just ended, as one
     *  text for a turn of their own; null when none is left. */
    takeLateSteers(): string | null {
        this.readSteerInbox();
        const waiting = this.steered.splice(0);
        return waiting.length ? waiting.join("\n\n") : null;
    }

    private async runTurn(prompt: string, signal: AbortSignal): Promise<TurnResult> {
        if (!this.options.child) {
            await this.options.hooks.event({ ...this.base("UserPromptSubmit"), prompt });
            // A new prompt, a new budget: its own ceiling, else the guideline.
            this.budget = effectiveBudget({ prompt, setting: this.options.workflowSize ?? null });
            this.started = 0;
        }
        this.halt = null;
        const submitted = this.options.child
            ? NO_OUTCOME
            : await this.userHook("UserPromptSubmit", { prompt }, signal);
        if (submitted.blocked !== null || this.halt !== null) {
            const reason = submitted.blocked ?? this.halt ?? "";
            this.halt = null;
            await this.stop();
            return {
                text: `Prompt blocked by a hook: ${reason}`.trim(),
                interrupted: false,
                stepLimit: false,
                steps: 0,
                blocked: reason
            };
        }
        this.transcript.user(prompt);
        if (!this.options.child) {
            this.checkpoints.push({
                prompt,
                at: Date.now(),
                messages: this.messages.length,
                files: new Map()
            });
            while (this.checkpoints.length > CHECKPOINTS_MOST) {
                const dropped = this.checkpoints.shift()!;
                this.checkpointBytes -= [...dropped.files.values()].reduce(
                    (size, buffer) => size + (buffer?.length ?? 0),
                    0
                );
            }
            this.persistCheckpoints();
        }
        this.turnStart = this.messages.length;
        this.request = prompt;
        this.messages.push({ role: "user", content: promptWithContext(prompt, submitted.context) });
        const maxSteps =
            this.options.maxSteps ?? (this.options.child ? SUBAGENT_MAX_STEPS : NATIVE_MAX_STEPS);
        let text = "";
        let steps = 0;
        let stopBlocks = 0;
        const guard = new LoopGuard();
        if (!this.options.child) {
            this.running = true;
            this.steered = [];
        }
        try {
            while (steps < maxSteps) {
                if (signal.aborted) throw signal.reason ?? new Error("aborted");
                if (this.dueForCompaction()) await this.compactAhead(signal);
                const events = [
                    this.pendingEvents,
                    this.takeSteered(),
                    this.options.child?.inbox?.() ?? null,
                    drainMonitors(this.state),
                    drainShells(this.state),
                    this.drainAgents()
                ]
                    .filter(Boolean)
                    .join("\n\n");
                this.pendingEvents = null;
                if (events) this.messages.push({ role: "user", content: events });
                steps++;
                const call = () => {
                    const system = this.systemPrompt(this.options.environment.memory);
                    const sent = withoutEarlierReasoning(this.messages, this.turnStart);
                    return generateText({
                        model: this.model,
                        ...(this.wire === "anthropic"
                            ? cacheMarked(system, sent)
                            : { system, messages: sent }),
                        tools: this.toolSet(),
                        maxRetries: 0,
                        abortSignal: signal,
                        ...this.stepOptions(),
                        ...(this.options.maxOutputTokens
                            ? { maxOutputTokens: this.options.maxOutputTokens }
                            : {})
                    });
                };
                let result: Awaited<ReturnType<typeof call>>;
                try {
                    result = await this.patiently(call, signal);
                } catch (error) {
                    // Too long for the model after all: compact once and try again.
                    if (signal.aborted || !isContextOverflow(error) || this.messages.length < 2)
                        throw error;
                    await this.compact(signal, "auto");
                    result = await this.patiently(call, signal);
                }
                this.countUsage(result.usage as never);
                // The window of the model that answered, which a routed name
                // or one this build does not know can only learn here.
                const window = Number(result.response.headers?.[WINDOW_HEADER]);
                if (window > 0) this.contextWindow = window;
                this.messages.push(...(result.response.messages as ModelMessage[]));
                const calls = result.toolCalls.map((call) => ({
                    id: call.toolCallId,
                    name: call.toolName,
                    input: (call as { input?: unknown }).input ?? {}
                }));
                const blocks: TranscriptBlock[] = [
                    ...(result.text.trim() ? [{ type: "text" as const, text: result.text }] : []),
                    ...calls.map((call) => ({
                        type: "tool_use" as const,
                        id: call.id,
                        name: call.name,
                        input: call.input
                    }))
                ];
                this.transcript.assistant(blocks, this.modelName);
                text = result.text;
                if (calls.length === 0) {
                    // A watch still armed wakes the turn with its next event.
                    if (await this.awaitMonitor(signal)) continue;
                    // A message the parent sent while this step ran keeps the
                    // turn going: the next step reads it first.
                    const mail = this.options.child?.inbox?.() ?? null;
                    if (mail) {
                        this.pendingEvents = mail;
                        continue;
                    }
                    // A message the person steered in as the model answered
                    // is read at the next step, before the turn may end.
                    this.readSteerInbox();
                    if (this.steered.length > 0) continue;
                    // Stop hooks may keep the turn going, their reason the next instruction.
                    if (stopBlocks >= STOP_BLOCK_CAP) break;
                    const stopping = await this.userHook(
                        this.options.child ? "SubagentStop" : "Stop",
                        { stop_hook_active: stopBlocks > 0, last_assistant_message: result.text },
                        signal
                    );
                    if (stopping.blocked === null || stopping.impossible || this.halt !== null)
                        break;
                    stopBlocks += 1;
                    const feedback = `Stop hook feedback:\n${stopping.blocked}`;
                    this.transcript.user(feedback);
                    this.messages.push({ role: "user", content: feedback });
                    continue;
                }
                // The same call with the same input again and again: stuck.
                const looped =
                    calls
                        .map((call) => guard.record(call.name, call.input))
                        .find((reason) => reason !== null) ?? null;
                if (looped) {
                    this.closeOpenCalls(`Not run: ${looped}`);
                    this.transcript.toolResults(
                        calls.map((call): TranscriptBlockToolResult => ({
                            type: "tool_result",
                            tool_use_id: call.id,
                            content: `Not run: ${looped}`,
                            is_error: true
                        }))
                    );
                    this.stoppedShort(looped);
                    await this.stop();
                    return {
                        text: looped,
                        interrupted: false,
                        stepLimit: false,
                        steps,
                        loop: looped
                    };
                }
                const outputs = await this.runCalls(calls, signal);
                this.transcript.toolResults(
                    outputs.map((output): TranscriptBlockToolResult => ({
                        type: "tool_result",
                        tool_use_id: output.id,
                        content: output.text,
                        ...(output.isError ? { is_error: true } : {})
                    }))
                );
                this.messages.push({
                    role: "tool",
                    content: outputs.map((output) => ({
                        type: "tool-result" as const,
                        toolCallId: output.id,
                        toolName: output.name,
                        output: output.isError
                            ? { type: "error-text" as const, value: output.text }
                            : { type: "text" as const, value: output.text }
                    }))
                });
                const media = outputs.flatMap((output) => output.media ?? []);
                if (media.length > 0) {
                    this.messages.push({
                        role: "user",
                        content: [
                            {
                                type: "text" as const,
                                text: "The images the tool results above refer to:"
                            },
                            ...media.map((item) => ({
                                type: "file" as const,
                                data: item.data,
                                mediaType: item.mediaType
                            }))
                        ]
                    });
                }
                if (this.halt !== null) {
                    text = this.halt || text;
                    this.halt = null;
                    await this.stop();
                    return { text, interrupted: false, stepLimit: false, steps };
                }
                if (steps >= maxSteps) {
                    text = `${text}\n\n[Stopped after ${maxSteps} steps.]`.trim();
                    if (!this.options.child) this.stoppedShort(stepLimitText(maxSteps));
                    await this.stop();
                    return { text, interrupted: false, stepLimit: true, steps };
                }
            }
        } catch (error) {
            if (!signal.aborted) throw error;
            this.closeOpenCalls();
            this.transcript.interrupted();
            this.messages.push({ role: "user", content: "[Request interrupted by user]" });
            await this.stop();
            return { text, interrupted: true, stepLimit: false, steps };
        }
        await this.stop();
        return { text, interrupted: false, stepLimit: false, steps };
    }

    /**
     * Ends a turn that stopped short with a sentence saying why, as the
     * agent's last words: in the conversation, so a Continue picks up knowing
     * it, and in the transcript, where the thread reads it to offer Continue
     * (`turn-stops.ts`).
     */
    private stoppedShort(why: string): void {
        this.messages.push({ role: "assistant", content: why });
        this.transcript.assistant([{ type: "text", text: why }], this.modelName);
    }

    /** Waits for a watch's next event while one is armed; true when there is
     *  one for the model, false when every watch has ended without more. */
    private async awaitMonitor(signal: AbortSignal): Promise<boolean> {
        while (monitorsArmed(this.state)) {
            const events = drainMonitors(this.state);
            if (events) {
                // Left for the next step's own drain, which pushes it.
                this.pendingEvents = events;
                return true;
            }
            await new Promise<void>((resolve) => {
                const timer = setTimeout(done, MONITOR_POLL_MS);
                function done() {
                    clearTimeout(timer);
                    signal.removeEventListener("abort", done);
                    resolve();
                }
                signal.addEventListener("abort", done, { once: true });
            });
            if (signal.aborted) throw signal.reason ?? new Error("aborted");
        }
        return false;
    }

    private async stop(): Promise<void> {
        if (!this.options.child)
            await this.options.hooks.event({ ...this.base("Stop"), stop_hook_active: false });
    }

    /** After an interruption mid-call, every call the model made gets a result,
     *  or the next request is malformed for most providers. */
    private closeOpenCalls(reason = "Interrupted by the user before it finished."): void {
        const last = this.messages.at(-1);
        if (!last || last.role !== "assistant" || typeof last.content === "string") return;
        const open = last.content.filter((part) => part.type === "tool-call");
        if (open.length === 0) return;
        this.messages.push({
            role: "tool",
            content: open.map((part) => ({
                type: "tool-result" as const,
                toolCallId: (part as { toolCallId: string }).toolCallId,
                toolName: (part as { toolName: string }).toolName,
                output: { type: "error-text" as const, value: reason }
            }))
        });
    }

    private async runCalls(
        calls: readonly { id: string; name: string; input: unknown }[],
        signal: AbortSignal
    ): Promise<(ToolOutput & { id: string; name: string })[]> {
        const byName = new Map(this.tools().map((entry) => [entry.name, entry]));
        // Read-only calls next to each other run together, as the model asked
        // them in parallel; anything that needs a yes or changes the checkout
        // runs alone, in order. Results keep the order the calls came in.
        const safe = (call: { name: string }) => {
            const entry = this.toolNamed(call.name, byName);
            return Boolean(entry && entry.gate === "none" && !entry.writes);
        };
        const one = async (call: { id: string; name: string; input: unknown }) => ({
            id: call.id,
            name: call.name,
            ...(await this.runCall(this.toolNamed(call.name, byName), call, signal))
        });
        const out: (ToolOutput & { id: string; name: string })[] = [];
        for (let index = 0; index < calls.length;) {
            if (!safe(calls[index]!)) {
                out.push(await one(calls[index]!));
                index++;
                continue;
            }
            let end = index;
            while (end < calls.length && safe(calls[end]!)) end++;
            out.push(...(await Promise.all(calls.slice(index, end).map(one))));
            index = end;
        }
        return out;
    }

    private async runCall(
        entry: NativeTool<never> | undefined,
        call: { id: string; name: string; input: unknown },
        signal: AbortSignal
    ): Promise<ToolOutput> {
        if (!entry) {
            const deferred = this.deferred().find((tool) => tool.name === call.name);
            if (deferred)
                return {
                    text: `${call.name} is a deferred tool whose schema is not loaded yet. Load it with ToolSearch ("select:${call.name}") first.`,
                    isError: true
                };
            return {
                text: `No such tool: ${call.name}. The tools are: ${this.tools()
                    .map((tool) => tool.name)
                    .join(", ")}.`,
                isError: true
            };
        }
        // An older name (Task) is the tool it now is (Agent) for hooks too.
        call = { ...call, name: entry.name };
        const parsed = (
            entry.schema as unknown as {
                safeParse: (value: unknown) => {
                    success: boolean;
                    data?: unknown;
                    error?: { message: string };
                };
            }
        ).safeParse(call.input);
        if (!parsed.success)
            return {
                text: `Invalid input for ${call.name}: ${parsed.error?.message ?? "rejected"}`,
                isError: true
            };
        let input = parsed.data as Record<string, unknown>;

        if (this.state.mode === "plan" && entry.writes) {
            return {
                text: "Plan mode: nothing may be changed yet. Finish the plan and present it with ExitPlanMode.",
                isError: true
            };
        }
        const hooked = await this.userHook(
            "PreToolUse",
            { tool_name: call.name, tool_input: input, tool_use_id: call.id },
            signal
        );
        if (hooked.decision === "deny" || hooked.blocked !== null) {
            return {
                text: hooked.decisionReason || hooked.blocked || "A hook refused this call.",
                isError: true
            };
        }
        if (hooked.updatedInput) {
            const changed = (
                entry.schema as unknown as {
                    safeParse: (value: unknown) => { success: boolean; data?: unknown };
                }
            ).safeParse(hooked.updatedInput);
            if (!changed.success)
                return {
                    text: `A hook changed the input of ${call.name} into one it does not take.`,
                    isError: true
                };
            input = changed.data as Record<string, unknown>;
        }
        const pre = {
            ...this.base("PreToolUse"),
            tool_name: call.name,
            tool_input: input,
            tool_use_id: call.id
        };
        let answer: Record<string, unknown> | undefined;
        /** What the person's answer adds to the result the model reads. */
        let note = "";
        if (entry.gate === "ask" && hooked.decision === "allow" && hooked.updatedInput) {
            // A hook answered the question itself (Claude Code: allow with updatedInput).
            answer = input;
        } else if (entry.gate === "ask") {
            const decision = readDecision(await this.options.hooks.decide(pre, signal));
            if (decision.behavior !== "allow") {
                return {
                    text:
                        decision.message ||
                        (call.name === "ExitPlanMode"
                            ? "The user did not approve the plan yet. Keep planning."
                            : "The user did not answer. Carry on with your best judgment."),
                    isError: decision.behavior === "none"
                };
            }
            answer = decision.updatedInput ?? input;
        } else {
            await this.options.hooks.event(pre);
            const permitted =
                hooked.decision === "allow"
                    ? null
                    : await this.permit(
                          entry,
                          call.name,
                          input,
                          call.id,
                          signal,
                          hooked.decision === "ask"
                      );
            if (typeof permitted === "string") return { text: permitted, isError: true };
            if (permitted) {
                // Allowed with a changed input: the hunks of an edit the
                // person kept, the rest rejected.
                const changed = (
                    entry.schema as unknown as {
                        safeParse: (value: unknown) => { success: boolean; data?: unknown };
                    }
                ).safeParse(permitted.input);
                if (!changed.success)
                    return {
                        text: `The answer changed the input of ${call.name} into one it does not take, so it did not run.`,
                        isError: true
                    };
                input = changed.data as Record<string, unknown>;
                note = permitted.note;
            }
        }
        await this.remember(call.name, input).catch(() => undefined);
        let output: ToolOutput;
        try {
            output = await entry.run(input as never, {
                ws: this.options.ws,
                state: this.state,
                signal,
                answer,
                ...(this.options.web ? { web: this.options.web } : {}),
                ask: (system: string, prompt: string, inner: AbortSignal) =>
                    this.ask(system, prompt, inner),
                deferred: { tools: this.deferred() },
                ...(this.options.child
                    ? {}
                    : {
                          subagent: (task: TaskInput, inner: AbortSignal) =>
                              this.subagent(task, inner),
                          message: (to: string, text: string) => this.messageSubagent(to, text)
                      })
            });
        } catch (error) {
            if (signal.aborted) throw error;
            output = { text: `${call.name} failed: ${(error as Error).message}`, isError: true };
        }
        if (note && !output.isError) output = { ...output, text: `${output.text}\n\n${note}` };
        await this.options.hooks.event({
            ...this.base(output.isError ? "PostToolUseFailure" : "PostToolUse"),
            tool_name: call.name,
            tool_input: input,
            tool_use_id: call.id,
            tool_response: output.text.slice(0, 2_000)
        });
        const after = await this.userHook(
            output.isError ? "PostToolUseFailure" : "PostToolUse",
            {
                tool_name: call.name,
                tool_input: input,
                tool_use_id: call.id,
                ...(output.isError ? { error: output.text } : { tool_response: output.text })
            },
            signal
        );
        return after.ran > 0 ? { ...output, text: postToolText(output.text, after) } : output;
    }

    /** Null when the call may run as asked, the refusal the model reads, or
     *  the input it runs with instead and what the model is told of it. */
    private async permit(
        entry: NativeTool<never>,
        name: string,
        input: Record<string, unknown>,
        id: string,
        signal: AbortSignal,
        /** A PreToolUse hook said "ask": the person is asked whatever stands. */
        forceAsk = false
    ): Promise<string | null | { readonly input: Record<string, unknown>; readonly note: string }> {
        if (!forceAsk) {
            if (entry.gate === "none") return null;
            if (this.state.mode === "bypassPermissions") return null;
            if (this.state.mode === "acceptEdits" && entry.gate === "edit") return null;
            if (
                this.state.mode === "auto" &&
                classifyActionRisk(name, input, { cwd: this.state.cwd }).risk === "safe"
            )
                return null;
            if (this.allowed.has(name)) return null;
        }
        void this.userHook(
            "Notification",
            {
                message: `Polar needs your permission to use ${name}`,
                notification_type: "permission_prompt"
            },
            signal
        ).catch(() => undefined);
        const decision = readDecision(
            await this.options.hooks.decide(
                {
                    ...this.base("PermissionRequest"),
                    tool_name: name,
                    tool_input: input,
                    tool_use_id: id,
                    ...(await this.fileBefore(name, input)),
                    permission_suggestions: [
                        {
                            type: "addRules",
                            rules: [{ toolName: name }],
                            behavior: "allow",
                            destination: "session"
                        }
                    ]
                },
                signal
            )
        );
        if (decision.behavior === "allow") {
            if (decision.always) this.allowed.add(name);
            return decision.updatedInput
                ? { input: decision.updatedInput, note: decision.message }
                : null;
        }
        if (decision.behavior === "deny") return decision.message || "The user denied this.";
        return "Nobody answered the permission prompt in time, so this did not run. Ask again later or try another approach.";
    }

    /**
     * What a Write is about to replace, so the prompt can show it as hunks to
     * keep or reject one by one: `file_before` is the file's text, null for a
     * new file; nothing when it cannot be read or is too large to offer.
     */
    private async fileBefore(
        name: string,
        input: Record<string, unknown>
    ): Promise<{ file_before?: string | null }> {
        if (
            name !== "Write" ||
            typeof input.file_path !== "string" ||
            typeof input.content !== "string"
        )
            return {};
        try {
            const where = await confinedPath(this.options.ws, this.state, input.file_path, "write");
            if ("error" in where) return {};
            const info = await this.options.ws.stat(where.path);
            if (!info) return { file_before: null };
            if (info.kind !== "file" || info.size + input.content.length > HUNK_TEXT_MOST)
                return {};
            const before = await this.options.ws.readFile(where.path);
            return { file_before: before.toString("utf8") };
        } catch {
            return {};
        }
    }

    private async subagent(task: TaskInput, signal: AbortSignal): Promise<string> {
        if (task.resume) return this.resumeSubagent(task, signal);
        const cap = this.budget?.cap ?? null;
        if (cap !== null && this.started >= cap) return sizeCapSentence(cap);
        this.started += 1;
        const agentId = randomUUID().replace(/-/g, "").slice(0, 16);
        const job: AgentJob = {
            id: agentId,
            description: task.description,
            type: task.subagent_type ?? "general-purpose",
            running: true,
            background: Boolean(task.run_in_background),
            controller: new AbortController()
        };
        this.state.agents.set(agentId, job);
        const run = async (): Promise<string> => {
            // Calls of one reply run together, never more than `maxAgents` at once.
            const inner = AbortSignal.any([
                job.controller!.signal,
                ...(job.background ? [] : [signal])
            ]);
            const release = await this.agentSlots.acquire(inner);
            try {
                job.result = await this.runSubagent(task, job, inner);
                return job.result;
            } catch (error) {
                if (!job.background) throw error;
                job.result = `The agent stopped: ${(error as Error).message}`;
                return job.result;
            } finally {
                release();
                job.running = false;
                this.readLateMail(job);
            }
        };
        if (job.background) {
            void run();
            return `Async agent launched successfully.\nagentId: ${agentId} (use it to resume the agent, or TaskStop to stop it)\nThe agent is working in the background. You will be notified with its report when it completes; do not poll it. Continue with other work meanwhile.`;
        }
        const report = await run();
        const where = job.worktree
            ? `\n\nIts changes are in the worktree ${job.worktree.path} (branch ${job.worktree.branch}).`
            : "";
        return `${report}${where}\n\nagentId: ${agentId} (pass it as resume to continue this agent)`;
    }

    /** Continues a finished subagent with its own context. */
    private async resumeSubagent(task: TaskInput, signal: AbortSignal): Promise<string> {
        const job = this.state.agents.get(task.resume!);
        const child = job?.session as NativeSession | undefined;
        if (!job || !child) return `No agent with ID ${task.resume} to resume.`;
        if (job.running)
            return `The agent ${job.id} is still running; send it a message with SendMessage, or wait for its report before resuming it.`;
        job.running = true;
        job.reported = false;
        try {
            const result = await child.turn(task.prompt, signal);
            job.result = result.text || "The subagent finished without a report.";
            return `${job.result}\n\nagentId: ${job.id}`;
        } finally {
            job.running = false;
            this.readLateMail(job);
        }
    }

    /**
     * SendMessage: a message for a subagent this session started. One still
     * running reads it before its next model call; one that finished
     * resumes in the background with it, as Claude Code's does, and reports
     * through the usual notification.
     */
    private messageSubagent(to: string, text: string): ToolOutput {
        const job = this.state.agents.get(to);
        if (!job) {
            const ids = [...this.state.agents.values()].map(
                (entry) => `${entry.id} (${entry.description})`
            );
            return {
                text: `No agent with ID ${to}.${ids.length ? ` Agents of this session: ${ids.join(", ")}.` : " This session has started no agents."}`,
                isError: true
            };
        }
        if (job.running) {
            (job.inbox ??= []).push(text);
            return {
                text: `Message sent to ${job.id} (${job.description}). It reads it before its next step; its report reaches you as before.`
            };
        }
        if (!(job.session instanceof NativeSession)) {
            return {
                text: `The agent ${job.id} stopped before it started, so it cannot take messages. Start a new one with Agent.`,
                isError: true
            };
        }
        (job.inbox ??= []).push(text);
        this.continueInBackground(job, job.session);
        return {
            text: `The agent ${job.id} (${job.description}) had finished; it resumed in the background with your message. You will be notified with its report when it completes; do not poll it.`
        };
    }

    /** Messages that reached a job after its last step looked, which its
     *  ended turn never read: it goes on in the background with them. */
    private readLateMail(job: AgentJob): void {
        if (job.running || !job.inbox?.length || !(job.session instanceof NativeSession)) return;
        this.continueInBackground(job, job.session);
    }

    /** Runs a finished subagent's waiting messages as turns of its own, in
     *  the background, under the session's limit on agents at once. */
    private continueInBackground(job: AgentJob, child: NativeSession): void {
        job.running = true;
        job.reported = false;
        job.background = true;
        job.controller = new AbortController();
        const signal = job.controller.signal;
        void (async () => {
            let release: (() => void) | null = null;
            try {
                release = await this.agentSlots.acquire(signal);
                for (let mail = takeInbox(job); mail && !signal.aborted; mail = takeInbox(job)) {
                    const result = await child.turn(mail, signal);
                    job.result = result.interrupted
                        ? "The agent stopped: Stopped with TaskStop."
                        : result.text || "The subagent finished without a report.";
                }
            } catch (error) {
                job.result = `The agent stopped: ${(error as Error).message}`;
            } finally {
                release?.();
                job.running = false;
            }
        })();
    }

    private async runSubagent(
        task: TaskInput,
        job: AgentJob,
        signal: AbortSignal
    ): Promise<string> {
        const agentId = job.id;
        const agentType = job.type;
        const custom = this.state.subagentTypes.find((type) => type.name === agentType);
        const builtIn = BUILT_IN_TYPES.find((type) => type.name === agentType);
        await this.options.hooks.event({
            ...this.base("SubagentStart"),
            agent_id: agentId,
            agent_type: agentType
        });
        const starting = await this.userHook(
            "SubagentStart",
            { agent_id: agentId, agent_type: agentType },
            signal
        );
        let cwd = this.state.cwd;
        let tree: { path: string; branch: string; base: string } | null = null;
        if (task.isolation === "worktree") {
            const made = await createWorktree(
                this.options.ws,
                this.state.cwd,
                worktreeName(`agent-${agentId.slice(0, 8)}`)
            );
            if ("error" in made) return `The agent could not get a worktree: ${made.error}`;
            tree = made;
            cwd = made.path;
        }
        // The call's own model, then the type's, then the role table's.
        const wanted = task.model ?? custom?.model ?? this.options.roleModels?.[agentType];
        const named =
            wanted && !/^(inherit|sonnet|opus|haiku|fable)$/i.test(wanted)
                ? (this.options.modelFor?.(wanted) ?? null)
                : null;
        const child = new NativeSession({
            ...this.options,
            ...(named ? { model: named, modelName: wanted! } : {}),
            mode: this.state.mode,
            ...(custom?.maxTurns ? { maxSteps: custom.maxTurns } : {}),
            agentPrompt: custom?.prompt || builtIn?.prompt || "",
            child: {
                tools: subagentTools(
                    agentType,
                    this.state.subagentTypes,
                    this.options.customTools ?? []
                ),
                agentId,
                agentType,
                inbox: () => takeInbox(job)
            }
        });
        child.state.cwd = cwd;
        child.state.dirs.push(...this.state.dirs.filter((dir) => !child.state.dirs.includes(dir)));
        // The parent's standing grants hold for its children.
        for (const name of this.allowed) child.allowed.add(name);
        job.session = child;
        try {
            const result = await child.turn(
                [
                    task.prompt,
                    ...starting.context,
                    "When you are done, answer with a concise report of what you found or did; it is all the caller will see."
                ].join("\n\n"),
                signal
            );
            if (tree) {
                const work = await worktreeWork(this.options.ws, tree).catch(() => ["unknown"]);
                if (work.length === 0)
                    await removeWorktree(this.options.ws, tree).catch(() => undefined);
                else job.worktree = { path: tree.path, branch: tree.branch };
            }
            return result.text || "The subagent finished without a report.";
        } finally {
            stopAllBackground(child.state);
            await this.options.hooks.event({
                ...this.base("SubagentStop"),
                agent_id: agentId,
                agent_type: agentType
            });
        }
    }

    /** One call of the session's model outside the conversation. */
    private async ask(system: string, prompt: string, signal: AbortSignal): Promise<string> {
        const result = await generateText({
            model: this.model,
            system,
            messages: [{ role: "user", content: prompt }],
            maxRetries: 0,
            abortSignal: signal
        });
        this.countUsage(result.usage as never, false);
        return result.text;
    }

    /** Empties the conversation (`/clear`): a new one in the same session. */
    clear(): void {
        this.messages = [];
        this.checkpoints.splice(0);
        this.checkpointBytes = 0;
        this.persistCheckpoints();
        this.state.read.clear();
        this.state.todos = [];
        this.state.tasks.clear();
        this.state.webSearches = 0;
        this.usage.lastInputTokens = 0;
        this.compactFloorChars = 0;
        // A resume reads from the last boundary on: from here, nothing.
        this.transcript.compacted();
    }

    /** Records a command the agent answered itself (`commands.ts`). */
    recordCommand(name: string, args: string, output: string): void {
        this.transcript.localCommand(name, args, output);
    }

    /** Sets the focus `/compact` gives the summary. */
    setCompactInstructions(text: string): void {
        this.compactInstructions = text.trim().slice(0, 5_000);
    }

    /**
     * The conversation summarized, never an empty text. Asked first exactly as
     * a step is - same system prompt, tools and messages - so all but the
     * request is read from the provider's cache instead of being paid for
     * again. When it no longer fits, or the model answers with a tool call or
     * nothing, it is asked over the conversation as text with its tool results
     * cut shorter, which also leaves out images. Throws when none gives one.
     */
    private async summarize(ask: string, signal: AbortSignal): Promise<string> {
        const most = this.contextWindow ? this.contextWindow * 2 : 200_000;
        const asText = (text: string) => ({
            system: "You write faithful, specific summaries of coding sessions.",
            messages: [
                {
                    role: "user" as const,
                    content: `<conversation>\n${text}\n</conversation>\n\n${ask}`
                }
            ]
        });
        const asStep = () => {
            const system = this.systemPrompt(this.options.environment.memory);
            const sent: ModelMessage[] = [
                ...withoutEarlierReasoning(this.messages, this.turnStart),
                { role: "user", content: ask }
            ];
            return {
                ...(this.wire === "anthropic"
                    ? cacheMarked(system, sent)
                    : { system, messages: sent }),
                tools: this.toolSet(),
                ...this.stepOptions()
            };
        };
        const tries = [
            asStep,
            () => asText(conversationText(this.messages, 4_000)),
            () => asText(conversationText(this.messages).slice(-most))
        ];
        let failure: unknown = new Error("the model gave no summary");
        for (const request of tries) {
            try {
                const result = await this.patiently(
                    () =>
                        generateText({
                            model: this.model,
                            ...request(),
                            maxRetries: 0,
                            abortSignal: signal
                        }),
                    signal
                );
                this.countUsage(result.usage as never);
                const text = result.text.trim();
                if (text && result.toolCalls.length === 0) return text;
            } catch (error) {
                if (signal.aborted || !isContextOverflow(error)) throw error;
                failure = error;
            }
        }
        throw failure;
    }

    /** Replaces the conversation with a summary the work can continue from. */
    async compact(
        signal: AbortSignal,
        trigger: "auto" | "manual" = "manual",
        instructions?: string
    ): Promise<void> {
        if (this.messages.length === 0) return;
        const custom = (instructions ?? this.compactInstructions).trim();
        await this.options.hooks.event({
            ...this.base("PreCompact"),
            trigger,
            custom_instructions: custom
        });
        const before = await this.userHook(
            "PreCompact",
            { trigger, custom_instructions: custom || null },
            signal
        );
        // A PreCompact hook may hold compaction off; its output adds instructions.
        if (before.blocked !== null) {
            this.holdCompaction();
            return;
        }
        const written = await this.summarize(
            [
                SUMMARY_PROMPT,
                ...(custom ? [`Focus the summary on: ${custom}`] : []),
                ...before.context
            ].join("\n\n"),
            signal
        );
        const open = this.state.todos.filter((todo) => todo.status !== "completed");
        const tasks = open.length
            ? `\n\nThe task list as it stands:\n${this.state.todos.map((todo) => `- [${todo.status}] ${todo.content}`).join("\n")}`
            : "";
        // A summary paraphrases; what was asked must not be.
        const asked = this.request.trim()
            ? `\n\nThe person's latest request, word for word:\n${this.request.trim().slice(0, REQUEST_KEPT_CHARS)}`
            : "";
        const summary = `This session continues from an earlier conversation, summarized here:\n\n${written}${asked}${tasks}`;
        this.messages = [{ role: "user", content: summary }];
        this.turnStart = 0;
        this.compactFloor = null;
        this.compactFloorChars = 0;
        // What was read before is no longer in view: read it again before editing.
        this.state.read.clear();
        this.usage.lastInputTokens = 0;
        this.checkpoints.splice(0);
        this.checkpointBytes = 0;
        this.persistCheckpoints();
        this.transcript.compacted(summary);
    }
}
