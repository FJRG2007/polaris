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
 * a test it is a scripted mock.
 */

import { withPairedToolCalls } from "@/lib/polar/tool-pairing";
import { randomUUID } from "node:crypto";
import { nativeSystemPrompt, type PromptEnvironment } from "@/lib/polar/native/prompt";
import { readDecision, type HookPayload, type HookSink } from "@/lib/polar/native/hooks";
import type { UserHooks } from "@/lib/polar/native/user-hooks";
import type { HookEvent } from "@/lib/polar/user-hooks/schema";
import { NO_OUTCOME, postToolText, promptWithContext, type HookOutcome } from "@/lib/polar/user-hooks/outcome";
import { generateText, tool, type LanguageModel, type ModelMessage, type ToolSet } from "ai";
import type { WebClient } from "@/lib/polar/native/web";
import { drainMonitors, monitorsArmed } from "@/lib/polar/native/monitor";
import {
    NATIVE_TOOLS,
    sessionState,
    subagentTools,
    toolsFor,
    type NativeTool,
    type PermissionMode,
    type SessionState,
    type TaskInput,
    type ToolOutput
} from "@/lib/polar/native/tools";
import type { Workspace } from "@/lib/polar/native/workspace";
import { TranscriptWriter, type TranscriptBlock, type TranscriptBlockToolResult } from "@/lib/polar/native/transcript";
import {
    AGENTS_AT_ONCE_DEFAULT,
    budgetPromptLine,
    effectiveBudget,
    sizeCapSentence,
    type AgentBudget,
    type WorkflowSize
} from "@/lib/polar/subagents/sizing";

/** At most `size` holders at once; the rest wait their turn in order. */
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
/** The conversation size, in characters of its JSON, that triggers compaction. */
export const COMPACT_AT_CHARS = 600_000;
/** How often a turn waiting on a watch looks for its next event. */
export const MONITOR_POLL_MS = 500;

const SUMMARY_PROMPT = [
    "Summarize this conversation so the work can continue from the summary alone.",
    "Keep: the user's requests and constraints in their own words, decisions made, files read and changed with what changed,",
    "commands run and their outcomes, errors and how they were fixed, the current task list, and exactly what remains to do next.",
    "Be specific: paths, names, commands. Do not add anything that did not happen."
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
    readonly compactAtChars?: number;
    readonly maxOutputTokens?: number;
    /** For a subagent: its tools, its sidechain transcript, no further Task. */
    readonly child?: { readonly tools: readonly NativeTool<never>[]; readonly agentId: string; readonly agentType?: string };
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
    /** Polaris's web route for WebFetch and WebSearch; absent, both say so. */
    readonly web?: WebClient;
}

export interface TurnResult {
    readonly text: string;
    readonly interrupted: boolean;
    readonly stepLimit: boolean;
    readonly steps: number;
    /** A UserPromptSubmit hook refused the prompt: its reason. */
    readonly blocked?: string;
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

    constructor(private readonly options: NativeSessionOptions) {
        this.state = sessionState(options.ws.root, options.mode ?? "default");
        this.model = options.model;
        this.modelName = options.modelName;
        this.transcript = new TranscriptWriter(
            options.sessionId,
            () => this.state.cwd,
            options.writeTranscript,
            Boolean(options.child)
        );
        this.agentSlots = new Semaphore(Math.max(1, options.maxAgents ?? AGENTS_AT_ONCE_DEFAULT));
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

    setModel(model: LanguageModel, name: string): void {
        this.model = model;
        this.modelName = name;
    }

    setMode(mode: PermissionMode): void {
        this.state.mode = mode;
    }

    private tools(): readonly NativeTool<never>[] {
        return toolsFor(this.options.child?.tools ?? [...NATIVE_TOOLS, ...(this.options.customTools ?? [])], this.options.ws.platform);
    }

    private toolSet(): ToolSet {
        return Object.fromEntries(
            // Declared without `execute`: every call comes back here to be gated
            // and run. The schema's type is erased; `runCall` parses the input.
            this.tools().map((entry) => [
                entry.name,
                tool({ description: entry.description, inputSchema: (entry.declared ?? entry.schema) as never } as never)
            ])
        ) as ToolSet;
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
    private async userHook(event: HookEvent, extra: Record<string, unknown>, signal: AbortSignal): Promise<HookOutcome> {
        if (!this.options.userHooks) return NO_OUTCOME;
        const child = this.options.child;
        const outcome = await this.options.userHooks.run(
            event,
            {
                ...this.base(event),
                ...(child ? { agent_id: child.agentId, agent_type: child.agentType ?? "general-purpose" } : {}),
                ...extra
            },
            signal
        );
        for (const notice of outcome.notices) this.options.onHookNotice?.(`${event} hook: ${notice}`);
        if (outcome.halt !== null) this.halt = outcome.halt;
        return outcome;
    }

    private systemPrompt(memory: PromptEnvironment["memory"]): string {
        const base = nativeSystemPrompt({
            ...this.options.environment,
            memory,
            cwd: this.state.cwd,
            model: this.modelName,
            planMode: this.state.mode === "plan"
        });
        const line = this.budget && !this.options.child ? budgetPromptLine(this.budget) : "";
        return [base, line, ...this.hookContext].filter(Boolean).join("\n\n");
    }

    /** Tells Polaris the session is up and where its transcript is. */
    async start(source: "startup" | "resume" = "startup"): Promise<void> {
        await this.options.hooks.event({ ...this.base("SessionStart"), source });
        const started = await this.userHook("SessionStart", { source, model: this.modelName }, AbortSignal.timeout(660_000));
        this.hookContext = [...started.context];
    }

    /** The session is ending: the person's SessionEnd hooks hear why. */
    async end(reason: "prompt_input_exit" | "other" = "other"): Promise<void> {
        await this.userHook("SessionEnd", { reason }, AbortSignal.timeout(61_000)).catch(() => undefined);
    }

    /** One user turn, to its end, an interruption, or the step ceiling. */
    async turn(prompt: string, signal: AbortSignal): Promise<TurnResult> {
        if (!this.options.child) {
            await this.options.hooks.event({ ...this.base("UserPromptSubmit"), prompt });
            // A new prompt, a new budget: its own ceiling, else the guideline.
            this.budget = effectiveBudget({ prompt, setting: this.options.workflowSize ?? null });
            this.started = 0;
        }
        this.halt = null;
        const submitted = this.options.child ? NO_OUTCOME : await this.userHook("UserPromptSubmit", { prompt }, signal);
        if (submitted.blocked !== null || this.halt !== null) {
            const reason = submitted.blocked ?? this.halt ?? "";
            this.halt = null;
            await this.stop();
            return { text: `Prompt blocked by a hook: ${reason}`.trim(), interrupted: false, stepLimit: false, steps: 0, blocked: reason };
        }
        this.transcript.user(prompt);
        this.messages.push({ role: "user", content: promptWithContext(prompt, submitted.context) });
        const maxSteps = this.options.maxSteps ?? (this.options.child ? SUBAGENT_MAX_STEPS : NATIVE_MAX_STEPS);
        let text = "";
        let steps = 0;
        let stopBlocks = 0;
        try {
            while (steps < maxSteps) {
                if (signal.aborted) throw signal.reason ?? new Error("aborted");
                if (JSON.stringify(this.messages).length > (this.options.compactAtChars ?? COMPACT_AT_CHARS)) {
                    await this.compact(signal, "auto");
                }
                const events = [this.pendingEvents, drainMonitors(this.state)].filter(Boolean).join("\n\n");
                this.pendingEvents = null;
                if (events) this.messages.push({ role: "user", content: events });
                steps++;
                const result = await generateText({
                    model: this.model,
                    system: this.systemPrompt(this.options.environment.memory),
                    messages: this.messages,
                    tools: this.toolSet(),
                    maxRetries: 0,
                    abortSignal: signal,
                    ...(this.options.maxOutputTokens ? { maxOutputTokens: this.options.maxOutputTokens } : {})
                });
                this.messages.push(...(result.response.messages as ModelMessage[]));
                const calls = result.toolCalls.map((call) => ({
                    id: call.toolCallId,
                    name: call.toolName,
                    input: (call as { input?: unknown }).input ?? {}
                }));
                const blocks: TranscriptBlock[] = [
                    ...(result.text.trim() ? [{ type: "text" as const, text: result.text }] : []),
                    ...calls.map((call) => ({ type: "tool_use" as const, id: call.id, name: call.name, input: call.input }))
                ];
                this.transcript.assistant(blocks, this.modelName);
                text = result.text;
                if (calls.length === 0) {
                    // A watch still armed wakes the turn with its next event.
                    if (await this.awaitMonitor(signal)) continue;
                    // Stop hooks may keep the turn going, their reason the next instruction.
                    if (stopBlocks >= STOP_BLOCK_CAP) break;
                    const stopping = await this.userHook(
                        this.options.child ? "SubagentStop" : "Stop",
                        { stop_hook_active: stopBlocks > 0, last_assistant_message: result.text },
                        signal
                    );
                    if (stopping.blocked === null || stopping.impossible || this.halt !== null) break;
                    stopBlocks += 1;
                    const feedback = `Stop hook feedback:\n${stopping.blocked}`;
                    this.transcript.user(feedback);
                    this.messages.push({ role: "user", content: feedback });
                    continue;
                }
                const outputs = await this.runCalls(calls, signal);
                this.transcript.toolResults(
                    outputs.map(
                        (output): TranscriptBlockToolResult => ({
                            type: "tool_result",
                            tool_use_id: output.id,
                            content: output.text,
                            ...(output.isError ? { is_error: true } : {})
                        })
                    )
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
                            { type: "text" as const, text: "The images the tool results above refer to:" },
                            ...media.map((item) => ({ type: "image" as const, image: item.data, mediaType: item.mediaType }))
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
        if (!this.options.child) await this.options.hooks.event({ ...this.base("Stop"), stop_hook_active: false });
    }

    /** After an interruption mid-call, every call the model made gets a result,
     *  or the next request is malformed for most providers. */
    private closeOpenCalls(): void {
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
                output: { type: "error-text" as const, value: "Interrupted by the user before it finished." }
            }))
        });
    }

    private async runCalls(
        calls: readonly { id: string; name: string; input: unknown }[],
        signal: AbortSignal
    ): Promise<(ToolOutput & { id: string; name: string })[]> {
        const byName = new Map(this.tools().map((entry) => [entry.name, entry]));
        // Read-only calls run together, as the model asked them in parallel;
        // anything that needs a yes or changes the checkout runs in order.
        const parallel = calls.every((call) => {
            const entry = byName.get(call.name);
            return entry && entry.gate === "none" && !entry.writes;
        });
        const one = async (call: { id: string; name: string; input: unknown }) => ({
            id: call.id,
            name: call.name,
            ...(await this.runCall(byName.get(call.name), call, signal))
        });
        if (parallel) return Promise.all(calls.map(one));
        const out: (ToolOutput & { id: string; name: string })[] = [];
        for (const call of calls) out.push(await one(call));
        return out;
    }

    private async runCall(
        entry: NativeTool<never> | undefined,
        call: { id: string; name: string; input: unknown },
        signal: AbortSignal
    ): Promise<ToolOutput> {
        if (!entry) return { text: `No such tool: ${call.name}`, isError: true };
        const parsed = (entry.schema as unknown as { safeParse: (value: unknown) => { success: boolean; data?: unknown; error?: { message: string } } }).safeParse(call.input);
        if (!parsed.success) return { text: `Invalid input for ${call.name}: ${parsed.error?.message ?? "rejected"}`, isError: true };
        let input = parsed.data as Record<string, unknown>;

        if (this.state.mode === "plan" && entry.writes) {
            return { text: "Plan mode: nothing may be changed yet. Finish the plan and present it with ExitPlanMode.", isError: true };
        }
        const hooked = await this.userHook("PreToolUse", { tool_name: call.name, tool_input: input, tool_use_id: call.id }, signal);
        if (hooked.decision === "deny" || hooked.blocked !== null) {
            return { text: hooked.decisionReason || hooked.blocked || "A hook refused this call.", isError: true };
        }
        if (hooked.updatedInput) {
            const changed = (entry.schema as unknown as { safeParse: (value: unknown) => { success: boolean; data?: unknown } }).safeParse(
                hooked.updatedInput
            );
            if (!changed.success) return { text: `A hook changed the input of ${call.name} into one it does not take.`, isError: true };
            input = changed.data as Record<string, unknown>;
        }
        const pre = { ...this.base("PreToolUse"), tool_name: call.name, tool_input: input, tool_use_id: call.id };
        let answer: Record<string, unknown> | undefined;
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
            const refusal =
                hooked.decision === "allow" ? null : await this.permit(entry, call.name, input, call.id, signal, hooked.decision === "ask");
            if (refusal) return { text: refusal, isError: true };
        }
        let output: ToolOutput;
        try {
            output = await entry.run(input as never, {
                ws: this.options.ws,
                state: this.state,
                signal,
                answer,
                ...(this.options.web ? { web: this.options.web } : {}),
                ask: (system: string, prompt: string, inner: AbortSignal) => this.ask(system, prompt, inner),
                ...(this.options.child ? {} : { subagent: (task: TaskInput, inner: AbortSignal) => this.subagent(task, inner) })
            });
        } catch (error) {
            if (signal.aborted) throw error;
            output = { text: `${call.name} failed: ${(error as Error).message}`, isError: true };
        }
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

    /** Null when the call may run, or the refusal the model reads. */
    private async permit(
        entry: NativeTool<never>,
        name: string,
        input: Record<string, unknown>,
        id: string,
        signal: AbortSignal,
        /** A PreToolUse hook said "ask": the person is asked whatever stands. */
        forceAsk = false
    ): Promise<string | null> {
        if (!forceAsk) {
            if (entry.gate === "none") return null;
            if (this.state.mode === "bypassPermissions") return null;
            if (this.state.mode === "acceptEdits" && entry.gate === "edit") return null;
            if (this.allowed.has(name)) return null;
        }
        void this.userHook(
            "Notification",
            { message: `Polar needs your permission to use ${name}`, notification_type: "permission_prompt" },
            signal
        ).catch(() => undefined);
        const decision = readDecision(
            await this.options.hooks.decide(
                {
                    ...this.base("PermissionRequest"),
                    tool_name: name,
                    tool_input: input,
                    tool_use_id: id,
                    permission_suggestions: [
                        { type: "addRules", rules: [{ toolName: name }], behavior: "allow", destination: "session" }
                    ]
                },
                signal
            )
        );
        if (decision.behavior === "allow") {
            if (decision.always) this.allowed.add(name);
            return null;
        }
        if (decision.behavior === "deny") return decision.message || "The user denied this.";
        return "Nobody answered the permission prompt in time, so this did not run. Ask again later or try another approach.";
    }

    private async subagent(task: TaskInput, signal: AbortSignal): Promise<string> {
        const cap = this.budget?.cap ?? null;
        if (cap !== null && this.started >= cap) return sizeCapSentence(cap);
        this.started += 1;
        // Calls of one reply run together, never more than `maxAgents` at once.
        const release = await this.agentSlots.acquire(signal);
        try {
            return await this.runSubagent(task, signal);
        } finally {
            release();
        }
    }

    private async runSubagent(task: TaskInput, signal: AbortSignal): Promise<string> {
        const agentId = randomUUID().replace(/-/g, "").slice(0, 16);
        const agentType = task.subagent_type ?? "general-purpose";
        await this.options.hooks.event({ ...this.base("SubagentStart"), agent_id: agentId, agent_type: agentType });
        const starting = await this.userHook("SubagentStart", { agent_id: agentId, agent_type: agentType }, signal);
        const child = new NativeSession({
            ...this.options,
            mode: this.state.mode,
            child: { tools: subagentTools(task.subagent_type), agentId, agentType }
        });
        child.state.cwd = this.state.cwd;
        // The parent's standing grants hold for its children.
        for (const name of this.allowed) child.allowed.add(name);
        try {
            const result = await child.turn(
                [
                    task.prompt,
                    ...starting.context,
                    "When you are done, answer with a concise report of what you found or did; it is all the caller will see."
                ].join("\n\n"),
                signal
            );
            return result.text || "The subagent finished without a report.";
        } finally {
            await this.options.hooks.event({ ...this.base("SubagentStop"), agent_id: agentId, agent_type: agentType });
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
        return result.text;
    }

    /** Replaces the conversation with a summary the work can continue from. */
    async compact(signal: AbortSignal, trigger: "auto" | "manual" = "manual"): Promise<void> {
        if (this.messages.length === 0) return;
        await this.options.hooks.event({ ...this.base("PreCompact"), trigger, custom_instructions: "" });
        const before = await this.userHook("PreCompact", { trigger, custom_instructions: null }, signal);
        // A PreCompact hook may hold compaction off; its output adds instructions.
        if (before.blocked !== null) return;
        const result = await generateText({
            model: this.model,
            system: "You write faithful, specific summaries of coding sessions.",
            messages: [...this.messages, { role: "user", content: [SUMMARY_PROMPT, ...before.context].join("\n\n") }],
            maxRetries: 0,
            abortSignal: signal
        });
        const summary = `This session continues from an earlier conversation, summarized here:\n\n${result.text.trim()}`;
        this.messages = [{ role: "user", content: summary }];
        this.transcript.compacted(summary);
    }
}
