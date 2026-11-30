/**
 * Runs the hooks one event matches: every config's groups are matched against
 * the event's input, identical handlers run once, and the rest run together,
 * each bounded by its own timeout, then are combined (`outcome.ts`).
 *
 * Where a handler runs is the caller's: `HookExecutors` carries one function
 * per handler type, and a type with none is skipped and counted, never run
 * somewhere else. The native engine gives a command executor that spawns in
 * the session's own sandbox; Chat gives none, so a command hook never runs on
 * the Polaris host.
 *
 * Pure but for the executors; server-free.
 */

import * as schema from "@/lib/polar/user-hooks/schema";
import * as outcome from "@/lib/polar/user-hooks/outcome";

/** One handler's input on standard input (or the request body): the event's
 *  payload, Claude Code's common fields included. */
export type HookInput = Readonly<Record<string, unknown>> & { readonly hook_event_name: string };

/** Most bytes kept of a command's stdout or stderr. */
export const STREAM_BYTES_MOST = 64 * 1024;

export interface HookExecutors {
    command?(
        handler: schema.HookHandler & { type: "command" },
        input: string,
        timeoutMs: number,
        signal: AbortSignal
    ): Promise<outcome.CommandRun>;
    http?(
        handler: schema.HookHandler & { type: "http" },
        body: string,
        timeoutMs: number,
        signal: AbortSignal
    ): Promise<{ status: number; body: string }>;
    /** The model's answer to the prompt, `$ARGUMENTS` already replaced. */
    prompt?(prompt: string, model: string | undefined, timeoutMs: number, signal: AbortSignal): Promise<string>;
}

/** A config and where it came from, for the notices. */
export interface HookSource {
    readonly label: string;
    readonly config: schema.HooksConfig;
}

/** The timeout a handler runs under, in seconds, Claude Code's defaults:
 *  600 for command and http, 30 for prompt, 30 on UserPromptSubmit, and
 *  SessionEnd's short budget unless the hook asks for longer (up to 60). */
export function timeoutSeconds(event: schema.HookEvent, handler: schema.HookHandler): number {
    if (event === "SessionEnd") return Math.min(handler.timeout ?? 2, 60);
    if (handler.timeout) return handler.timeout;
    if (handler.type === "prompt" || event === "UserPromptSubmit") return 30;
    return schema.HOOK_TIMEOUT_MOST;
}

/** The handlers that match, once each, with the source that named them first. Pure. */
export function matchingHandlers(
    sources: readonly HookSource[],
    event: schema.HookEvent,
    input: HookInput
): { label: string; handler: schema.HookHandler }[] {
    const field = schema.MATCHER_FIELD[event];
    const value = field ? input[field] : undefined;
    const seen = new Set<string>();
    const out: { label: string; handler: schema.HookHandler }[] = [];
    for (const source of sources) {
        for (const group of source.config[event] ?? []) {
            // Events with no matcher ignore one, as Claude Code does.
            if (field && !schema.matcherMatches(group.matcher, typeof value === "string" ? value : undefined)) continue;
            for (const handler of group.hooks) {
                const key = JSON.stringify(handler);
                if (seen.has(key)) continue;
                seen.add(key);
                out.push({ label: source.label, handler });
            }
        }
    }
    return out;
}

/** `$ARGUMENTS` replaced by the input JSON, `\$` read as a literal dollar;
 *  a prompt without the placeholder gets the input after it. Pure. */
export function promptText(prompt: string, input: string): string {
    let used = false;
    const replaced = prompt.replace(/\\\$|\$ARGUMENTS/g, (found) => {
        if (found === "\\$") return "$";
        used = true;
        return input;
    });
    return used ? replaced : `${replaced}\n\n${input}`;
}

/** What a handler is called in a notice. Pure. */
export function handlerLabel(handler: schema.HookHandler): string {
    const text = handler.type === "command" ? handler.command : handler.type === "http" ? handler.url : handler.prompt;
    return `${handler.type} "${text.length > 60 ? `${text.slice(0, 60)}…` : text}"`;
}

/** Instructions a prompt hook's model is given, so it answers in the shape read back. */
export const PROMPT_HOOK_SYSTEM =
    'You evaluate one event of a coding agent against the user\'s rule. Answer with only a JSON object: {"ok": true} to let it go ahead, or {"ok": false, "reason": "why, in one sentence"} to stop it.';

async function runOne(
    event: schema.HookEvent,
    handler: schema.HookHandler,
    input: string,
    executors: HookExecutors,
    signal: AbortSignal
): Promise<outcome.HookResult | null> {
    const seconds = timeoutSeconds(event, handler);
    const timeoutMs = seconds * 1000;
    const bounded = AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]);
    const failed = (reason: string): outcome.HookResult => ({
        kind: "error",
        reason,
        decision: null,
        updatedInput: null,
        updatedToolOutput: null,
        context: "",
        systemMessage: "",
        halt: null,
        impossible: false
    });
    try {
        if (handler.type === "command") {
            if (!executors.command) return null;
            const run = await executors.command(handler, input, timeoutMs, bounded);
            return outcome.readCommandRun(
                event,
                { ...run, stdout: run.stdout.slice(0, STREAM_BYTES_MOST), stderr: run.stderr.slice(0, STREAM_BYTES_MOST) },
                seconds
            );
        }
        if (handler.type === "http") {
            if (!executors.http) return null;
            const answer = await executors.http(handler, input, timeoutMs, bounded);
            return outcome.readHttpAnswer(event, answer.status, answer.body.slice(0, STREAM_BYTES_MOST));
        }
        if (!executors.prompt) return null;
        const text = await executors.prompt(promptText(handler.prompt, input), handler.model, timeoutMs, bounded);
        return outcome.readPromptAnswer(event, text);
    } catch (error) {
        if (signal.aborted) throw error;
        if (bounded.aborted) return failed(`it ran past ${seconds} s and was stopped`);
        return failed((error as Error).message || "it could not run");
    }
}

export interface HookRun {
    readonly outcome: outcome.HookOutcome;
    /** Matching handlers this place does not run (a command hook in Chat). */
    readonly skipped: number;
}

/** Runs every handler `event` matches and combines what they said. Throws
 *  only when `signal` aborts. */
export async function runHooks(
    sources: readonly HookSource[],
    event: schema.HookEvent,
    input: HookInput,
    executors: HookExecutors,
    signal: AbortSignal
): Promise<HookRun> {
    const handlers = matchingHandlers(sources, event, input);
    if (handlers.length === 0) return { outcome: outcome.NO_OUTCOME, skipped: 0 };
    const body = JSON.stringify(input);
    const results = await Promise.all(
        handlers.map(async ({ label, handler }) => ({
            label: `${label} ${handlerLabel(handler)}`,
            result: await runOne(event, handler, body, executors, signal)
        }))
    );
    const ran = results.filter((entry): entry is { label: string; result: outcome.HookResult } => entry.result !== null);
    return { outcome: outcome.combineResults(ran), skipped: results.length - ran.length };
}
