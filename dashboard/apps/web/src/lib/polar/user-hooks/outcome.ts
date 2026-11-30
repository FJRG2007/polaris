/**
 * What a hook's run means, read the way Claude Code reads it
 * (https://code.claude.com/docs/en/hooks, "Exit codes" and "JSON output"):
 *
 * - exit 0: stdout that is one JSON object is the hook's answer; any other
 *   stdout is context on UserPromptSubmit and SessionStart, ignored elsewhere.
 * - exit 2: a block, stderr the reason. What a block does is the event's:
 *   the tool does not run, the prompt is refused, the turn keeps going.
 * - any other exit, a timeout, or output that does not read: a non-blocking
 *   error the person is told of; the action goes ahead.
 *
 * JSON is read on any exit code; an exit 2 stays a block whatever it says.
 * Several hooks on one event are combined: a block wins, and the permission
 * decision follows `deny > defer > ask > allow`.
 *
 * Pure and server-free.
 */

import { z } from "zod";
import type { HookEvent } from "@/lib/polar/user-hooks/schema";

/** Claude Code's cap on additionalContext, systemMessage and plain stdout. */
export const OUTPUT_CHARS_MOST = 10_000;

export type PermissionDecision = "allow" | "deny" | "ask" | "defer";

/** One hook's reading. */
export interface HookResult {
    /** `error`: it failed without blocking; `reason` says how. */
    readonly kind: "ok" | "block" | "error";
    readonly reason: string;
    readonly decision: PermissionDecision | null;
    readonly updatedInput: Record<string, unknown> | null;
    readonly updatedToolOutput: string | null;
    readonly context: string;
    readonly systemMessage: string;
    /** `continue: false`: the agent stops after this, with this reason. */
    readonly halt: string | null;
    /** A prompt hook on Stop said the work cannot be finished. */
    readonly impossible: boolean;
}

/** Every hook of one event, combined. */
export interface HookOutcome {
    /** The block's reason, or null when nothing blocked. */
    readonly blocked: string | null;
    readonly decision: PermissionDecision | null;
    readonly decisionReason: string;
    readonly updatedInput: Record<string, unknown> | null;
    readonly updatedToolOutput: string | null;
    /** Context for the model, one entry per hook that gave some. */
    readonly context: readonly string[];
    /** For the person: warnings and the hooks that failed. */
    readonly notices: readonly string[];
    readonly halt: string | null;
    readonly impossible: boolean;
    /** How many hooks ran. */
    readonly ran: number;
}

export const NO_OUTCOME: HookOutcome = {
    blocked: null,
    decision: null,
    decisionReason: "",
    updatedInput: null,
    updatedToolOutput: null,
    context: [],
    notices: [],
    halt: null,
    impossible: false,
    ran: 0
};

const cap = (text: string) => (text.length > OUTPUT_CHARS_MOST ? `${text.slice(0, OUTPUT_CHARS_MOST)}…` : text);

const outputSchema = z
    .object({
        continue: z.boolean().optional(),
        stopReason: z.string().optional(),
        suppressOutput: z.boolean().optional(),
        systemMessage: z.string().optional(),
        decision: z.enum(["block", "approve"]).optional(),
        reason: z.string().optional(),
        hookSpecificOutput: z
            .object({
                hookEventName: z.string().optional(),
                permissionDecision: z.enum(["allow", "deny", "ask", "defer"]).optional(),
                permissionDecisionReason: z.string().optional(),
                updatedInput: z.record(z.string(), z.unknown()).optional(),
                additionalContext: z.string().optional(),
                updatedToolOutput: z.unknown().optional()
            })
            .passthrough()
            .optional()
    })
    .passthrough();

const EMPTY: HookResult = {
    kind: "ok",
    reason: "",
    decision: null,
    updatedInput: null,
    updatedToolOutput: null,
    context: "",
    systemMessage: "",
    halt: null,
    impossible: false
};

/** Whether a text is exactly one JSON object, and that object. */
function jsonObject(text: string): Record<string, unknown> | null {
    const trimmed = text.trim();
    if (!trimmed.startsWith("{") || !trimmed.endsWith("}")) return null;
    try {
        const value: unknown = JSON.parse(trimmed);
        return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
    } catch {
        return null;
    }
}

/** Plain stdout is context only on these, as in Claude Code; on PreCompact it
 *  is the compaction's extra instructions. */
const PLAIN_CONTEXT: ReadonlySet<HookEvent> = new Set(["UserPromptSubmit", "SessionStart", "PreCompact"]);

/** Where `decision: "block"` means something. */
const BLOCKABLE: ReadonlySet<HookEvent> = new Set([
    "UserPromptSubmit",
    "PostToolUse",
    "PostToolUseFailure",
    "Stop",
    "SubagentStop",
    "PreCompact"
]);

/** The hook's JSON answer as a result; `exit2` keeps a block a block. */
function fromJson(event: HookEvent, json: Record<string, unknown>, exit2: string | null): HookResult {
    const parsed = outputSchema.safeParse(json);
    if (!parsed.success) return { ...EMPTY, kind: "error", reason: "its JSON answer does not have Claude Code's shape" };
    const out = parsed.data;
    const specific = out.hookSpecificOutput ?? {};
    // The deprecated top-level values on PreToolUse: approve -> allow, block -> deny.
    let decision: PermissionDecision | null = specific.permissionDecision ?? null;
    if (!decision && event === "PreToolUse" && out.decision) decision = out.decision === "approve" ? "allow" : "deny";
    if (event !== "PreToolUse") decision = null;
    const blockedByJson = out.decision === "block" && BLOCKABLE.has(event);
    const blockReason = exit2 ?? (blockedByJson ? (out.reason ?? "") : null);
    const toolOutput = specific.updatedToolOutput;
    return {
        kind: blockReason !== null ? "block" : "ok",
        reason: cap(blockReason ?? specific.permissionDecisionReason ?? out.reason ?? ""),
        // An exit 2 on PreToolUse stays a refusal even with "allow".
        decision: exit2 !== null && event === "PreToolUse" ? "deny" : decision,
        updatedInput: specific.updatedInput ?? null,
        updatedToolOutput:
            event === "PostToolUse" && toolOutput !== undefined
                ? cap(typeof toolOutput === "string" ? toolOutput : JSON.stringify(toolOutput))
                : null,
        context: cap(specific.additionalContext ?? ""),
        systemMessage: cap(out.systemMessage ?? ""),
        halt: out.continue === false ? cap(out.stopReason ?? "") : null,
        impossible: false
    };
}

export interface CommandRun {
    readonly code: number | null;
    readonly stdout: string;
    readonly stderr: string;
    readonly timedOut: boolean;
}

/** A command hook's run as a result. Pure. */
export function readCommandRun(event: HookEvent, run: CommandRun, timeoutSeconds: number): HookResult {
    if (run.timedOut) return { ...EMPTY, kind: "error", reason: `it ran past ${timeoutSeconds} s and was stopped` };
    const exit2 = run.code === 2 ? cap(run.stderr.trim()) || "Blocked by a hook." : null;
    const json = jsonObject(run.stdout);
    if (json) return fromJson(event, json, exit2);
    if (exit2 !== null) {
        return { ...EMPTY, kind: "block", reason: exit2, decision: event === "PreToolUse" ? "deny" : null };
    }
    if (run.code !== 0) {
        const said = run.stderr.trim() || run.stdout.trim();
        return { ...EMPTY, kind: "error", reason: cap(`exited with ${run.code ?? "a signal"}${said ? `: ${said}` : ""}`) };
    }
    const text = run.stdout.trim();
    return { ...EMPTY, context: PLAIN_CONTEXT.has(event) ? cap(text) : "" };
}

/** An http hook's answer as a result: a 2xx with an empty body is success, a
 *  2xx JSON object is the answer, anything else a non-blocking error. Pure. */
export function readHttpAnswer(event: HookEvent, status: number, body: string): HookResult {
    if (status < 200 || status > 299) return { ...EMPTY, kind: "error", reason: `answered ${status}` };
    if (!body.trim()) return EMPTY;
    const json = jsonObject(body);
    if (!json) return { ...EMPTY, kind: "error", reason: "its answer is not a JSON object" };
    return fromJson(event, json, null);
}

const promptAnswerSchema = z.object({ ok: z.boolean(), reason: z.string().optional(), impossible: z.boolean().optional() });

/**
 * A prompt hook's model answer, `{ "ok": true }` or `{ "ok": false, "reason": "..." }`,
 * as a result: not ok blocks the action (on PreToolUse, a denial). The JSON may
 * sit in a code fence. Pure.
 */
export function readPromptAnswer(event: HookEvent, text: string): HookResult {
    const fenced = /```(?:json)?\s*([\s\S]*?)```/.exec(text)?.[1] ?? text;
    const start = fenced.indexOf("{");
    const end = fenced.lastIndexOf("}");
    const json = start >= 0 && end > start ? jsonObject(fenced.slice(start, end + 1)) : null;
    const parsed = json ? promptAnswerSchema.safeParse(json) : null;
    if (!parsed?.success) return { ...EMPTY, kind: "error", reason: "the model did not answer with {\"ok\": ...}" };
    if (parsed.data.ok) return EMPTY;
    const reason = cap(parsed.data.reason?.trim() || "Blocked by a prompt hook.");
    return {
        ...EMPTY,
        kind: "block",
        reason,
        decision: event === "PreToolUse" ? "deny" : null,
        impossible: parsed.data.impossible === true
    };
}

const RANK: Record<PermissionDecision, number> = { deny: 4, defer: 3, ask: 2, allow: 1 };

/** Every result of one event, combined. `labels` names each for a notice. Pure. */
export function combineResults(results: readonly { label: string; result: HookResult }[]): HookOutcome {
    if (results.length === 0) return NO_OUTCOME;
    let blocked: string | null = null;
    let decision: PermissionDecision | null = null;
    let decisionReason = "";
    let updatedInput: Record<string, unknown> | null = null;
    let updatedToolOutput: string | null = null;
    let halt: string | null = null;
    let impossible = false;
    const context: string[] = [];
    const notices: string[] = [];
    for (const { label, result } of results) {
        if (result.kind === "error") {
            notices.push(`${label}: ${result.reason}`);
            continue;
        }
        if (result.kind === "block") {
            blocked = blocked ? `${blocked}\n${result.reason}` : result.reason;
            impossible ||= result.impossible;
        }
        if (result.decision && (!decision || RANK[result.decision] > RANK[decision])) {
            decision = result.decision;
            decisionReason = result.reason;
        }
        // The input a hook changed is taken only with its allow or ask.
        if (result.updatedInput && (result.decision === "allow" || result.decision === "ask")) {
            updatedInput = result.updatedInput;
        }
        if (result.updatedToolOutput !== null) updatedToolOutput = result.updatedToolOutput;
        if (result.context) context.push(result.context);
        if (result.systemMessage) notices.push(result.systemMessage);
        if (result.halt !== null) halt = halt ?? (result.halt || "A hook stopped the session.");
    }
    return {
        blocked,
        decision,
        decisionReason,
        updatedInput: decision === "deny" || decision === "defer" ? null : updatedInput,
        updatedToolOutput,
        context,
        notices,
        halt,
        impossible,
        ran: results.length
    };
}

/**
 * A tool's result as the model reads it after PostToolUse: the hook's
 * replacement output, if one gave it, then a block's reason and any context
 * beside it, as Claude Code adds them next to the result. Pure.
 */
export function postToolText(text: string, after: HookOutcome): string {
    const parts = [after.updatedToolOutput ?? text];
    if (after.blocked) parts.push(`PostToolUse hook feedback:\n${after.blocked}`);
    if (after.context.length > 0) parts.push(after.context.join("\n"));
    return parts.join("\n\n");
}

/** A prompt with the context UserPromptSubmit hooks added, for the model only. Pure. */
export function promptWithContext(prompt: string, context: readonly string[]): string {
    if (context.length === 0) return prompt;
    return `${prompt}\n\n<user-prompt-submit-hook>\n${context.join("\n")}\n</user-prompt-submit-hook>`;
}
