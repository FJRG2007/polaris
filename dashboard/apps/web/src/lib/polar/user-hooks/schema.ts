/**
 * A person's hooks, in Claude Code's own shape (https://code.claude.com/docs/en/hooks):
 * `{ "<Event>": [{ "matcher": "Edit|Write", "hooks": [{ "type": "command", "command": "..." }] }] }`,
 * so a `hooks` block copied from a `.claude/settings.json` works here unchanged
 * and one written here works in Claude Code.
 *
 * Polar runs the events its engines have: the tool events, the prompt, the
 * stop of a turn or a subagent, the session's start and end, a notification and
 * compaction. Handlers are `command` (shell form, or exec form with `args`),
 * `http` and `prompt`; another type Claude Code knows (`mcp_tool`, `agent`) is
 * kept in a copied file but not run, and the reader says which were skipped.
 *
 * Pure and server-free: the native engine bundles it into the session process.
 */

import { z } from "zod";

export const HOOK_EVENTS = [
    "PreToolUse",
    "PostToolUse",
    "PostToolUseFailure",
    "UserPromptSubmit",
    "Stop",
    "SubagentStart",
    "SubagentStop",
    "SessionStart",
    "SessionEnd",
    "Notification",
    "PreCompact"
] as const;

export type HookEvent = (typeof HOOK_EVENTS)[number];

/** The input field each event's matcher is tested against; null where Claude
 *  Code ignores a matcher. */
export const MATCHER_FIELD: Record<HookEvent, string | null> = {
    PreToolUse: "tool_name",
    PostToolUse: "tool_name",
    PostToolUseFailure: "tool_name",
    UserPromptSubmit: null,
    Stop: null,
    SubagentStart: "agent_type",
    SubagentStop: "agent_type",
    SessionStart: "source",
    SessionEnd: "reason",
    Notification: "notification_type",
    PreCompact: "trigger"
};

/** The events a `prompt` handler may run on (Claude Code's list, cut to these events). */
export const PROMPT_EVENTS: ReadonlySet<HookEvent> = new Set([
    "PreToolUse",
    "PostToolUse",
    "PostToolUseFailure",
    "UserPromptSubmit",
    "Stop",
    "SubagentStop"
]);

/** Longest a handler may be given, in seconds (Claude Code's own command default). */
export const HOOK_TIMEOUT_MOST = 600;
export const GROUPS_MOST = 50;
export const HANDLERS_MOST = 20;
export const COMMAND_MOST = 4_000;
export const PROMPT_MOST = 8_000;
export const MATCHER_MOST = 500;
/** The stored config as JSON, at most. */
export const CONFIG_BYTES_MOST = 64 * 1024;

const timeout = z.number().int().min(1).max(HOOK_TIMEOUT_MOST).optional();

const noControl = (value: string) => !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(value);

export const commandHandlerSchema = z.object({
    type: z.literal("command"),
    command: z.string().trim().min(1).max(COMMAND_MOST).refine(noControl, "control character"),
    /** Exec form: `command` is the program, run with these arguments and no shell. */
    args: z.array(z.string().max(COMMAND_MOST).refine(noControl, "control character")).max(64).optional(),
    timeout
});

export const httpHandlerSchema = z.object({
    type: z.literal("http"),
    url: z
        .string()
        .trim()
        .url()
        .max(2_000)
        .refine((value) => /^https?:\/\//i.test(value), "must be http(s)"),
    headers: z
        .record(z.string().regex(/^[A-Za-z0-9-]{1,64}$/), z.string().max(2_000).refine(noControl, "control character"))
        .refine((value) => Object.keys(value).length <= 20, "too many headers")
        .optional(),
    timeout
});

export const promptHandlerSchema = z.object({
    type: z.literal("prompt"),
    prompt: z.string().trim().min(1).max(PROMPT_MOST),
    model: z.string().trim().min(1).max(200).optional(),
    timeout
});

export const handlerSchema = z.discriminatedUnion("type", [commandHandlerSchema, httpHandlerSchema, promptHandlerSchema]);
export type HookHandler = z.infer<typeof handlerSchema>;

export const groupSchema = z.object({
    matcher: z.string().max(MATCHER_MOST).optional(),
    hooks: z.array(handlerSchema).min(1).max(HANDLERS_MOST)
});
export type HookGroup = z.infer<typeof groupSchema>;

export type HooksConfig = Partial<Record<HookEvent, HookGroup[]>>;

/** Why one part of a config was not taken, by path. */
export interface HookIssue {
    readonly path: string;
    readonly problem:
        | "unknown_event"
        | "not_a_list"
        | "too_many"
        | "invalid_group"
        | "invalid_handler"
        | "unsupported_type"
        | "prompt_not_here"
        | "bad_matcher";
}

/** Whether a matcher is read as a regular expression (Claude Code: anything
 *  beyond letters, digits, `_`, `-`, space, `,` and `|`). */
function isPattern(matcher: string): boolean {
    return /[^A-Za-z0-9_\- ,|]/.test(matcher);
}

/** A matcher that cannot be compiled, or null. */
export function matcherProblem(matcher: string | undefined): string | null {
    if (!matcher || matcher === "*" || !isPattern(matcher)) return null;
    try {
        new RegExp(matcher);
        return null;
    } catch (error) {
        return (error as Error).message;
    }
}

/**
 * Whether a matcher matches a value, the way Claude Code reads one: `*`, empty
 * or absent match everything; a plain word or a `|`/`,` list matches exactly;
 * anything else is an unanchored regular expression. A pattern that does not
 * compile matches nothing. Pure.
 */
export function matcherMatches(matcher: string | undefined, value: string | undefined): boolean {
    if (matcher === undefined || matcher === "" || matcher === "*") return true;
    if (value === undefined) return false;
    if (!isPattern(matcher)) {
        return matcher
            .split(/[|,]/)
            .map((part) => part.trim())
            .filter(Boolean)
            .includes(value);
    }
    try {
        return new RegExp(matcher).test(value);
    } catch {
        return false;
    }
}

/**
 * A `hooks` object read leniently: every group and handler that reads is kept,
 * and each one that does not is named, so one bad entry in a copied settings
 * file costs that entry, not the file. Saving refuses a config with any issue,
 * so what is stored always reads whole. Pure.
 */
export function readHooksConfig(raw: unknown): { config: HooksConfig; issues: HookIssue[] } {
    const config: HooksConfig = {};
    const issues: HookIssue[] = [];
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
        if (raw !== undefined && raw !== null) issues.push({ path: "hooks", problem: "not_a_list" });
        return { config, issues };
    }
    for (const [event, groups] of Object.entries(raw as Record<string, unknown>)) {
        if (!(HOOK_EVENTS as readonly string[]).includes(event)) {
            issues.push({ path: event, problem: "unknown_event" });
            continue;
        }
        const name = event as HookEvent;
        if (!Array.isArray(groups)) {
            issues.push({ path: event, problem: "not_a_list" });
            continue;
        }
        if (groups.length > GROUPS_MOST) issues.push({ path: event, problem: "too_many" });
        const kept: HookGroup[] = [];
        groups.slice(0, GROUPS_MOST).forEach((group, index) => {
            const at = `${event}[${index}]`;
            if (!group || typeof group !== "object" || !Array.isArray((group as { hooks?: unknown }).hooks)) {
                issues.push({ path: at, problem: "invalid_group" });
                return;
            }
            const matcher = (group as { matcher?: unknown }).matcher;
            if (matcher !== undefined && (typeof matcher !== "string" || matcher.length > MATCHER_MOST)) {
                issues.push({ path: `${at}.matcher`, problem: "invalid_group" });
                return;
            }
            if (typeof matcher === "string" && matcherProblem(matcher)) {
                issues.push({ path: `${at}.matcher`, problem: "bad_matcher" });
                return;
            }
            const handlers: HookHandler[] = [];
            ((group as { hooks: unknown[] }).hooks).slice(0, HANDLERS_MOST).forEach((entry, position) => {
                const where = `${at}.hooks[${position}]`;
                const type = entry && typeof entry === "object" ? (entry as { type?: unknown }).type : undefined;
                if (type !== "command" && type !== "http" && type !== "prompt") {
                    issues.push({ path: where, problem: typeof type === "string" ? "unsupported_type" : "invalid_handler" });
                    return;
                }
                if (type === "prompt" && !PROMPT_EVENTS.has(name)) {
                    issues.push({ path: where, problem: "prompt_not_here" });
                    return;
                }
                const parsed = handlerSchema.safeParse(entry);
                if (!parsed.success) {
                    issues.push({ path: where, problem: "invalid_handler" });
                    return;
                }
                handlers.push(parsed.data);
            });
            if ((group as { hooks: unknown[] }).hooks.length > HANDLERS_MOST) issues.push({ path: at, problem: "too_many" });
            if (handlers.length > 0) kept.push({ ...(typeof matcher === "string" ? { matcher } : {}), hooks: handlers });
        });
        if (kept.length > 0) config[name] = kept;
    }
    return { config, issues };
}

/** How many handlers a config holds. Pure. */
export function handlerCount(config: HooksConfig): number {
    return Object.values(config).reduce(
        (sum, groups) => sum + (groups ?? []).reduce((inner, group) => inner + group.hooks.length, 0),
        0
    );
}

/** The `hooks` block of a settings file's text (`.claude/settings.json`), or
 *  null when the file has none or is not JSON. Pure. */
export function hooksOfSettingsFile(text: string): unknown {
    try {
        const parsed: unknown = JSON.parse(text);
        if (!parsed || typeof parsed !== "object") return null;
        const settings = parsed as { hooks?: unknown; disableAllHooks?: unknown };
        if (settings.disableAllHooks === true) return null;
        return settings.hooks ?? null;
    } catch {
        return null;
    }
}

export type ParseRefusal =
    | { readonly problem: "invalid_json" }
    | { readonly problem: "too_large" }
    | { readonly problem: "issues"; readonly issues: readonly HookIssue[] };

/** The hooks text a person typed, read for saving: JSON, within the size,
 *  and with no issue at all. A `{ "hooks": ... }` settings file is taken too. Pure. */
export function parseHooksText(text: string): { hooks: HooksConfig } | ParseRefusal {
    if (new TextEncoder().encode(text).length > CONFIG_BYTES_MOST) return { problem: "too_large" };
    const trimmed = text.trim();
    if (!trimmed) return { hooks: {} };
    let raw: unknown;
    try {
        raw = JSON.parse(trimmed);
    } catch {
        return { problem: "invalid_json" };
    }
    // A whole settings file pasted in: its `hooks` block.
    if (raw && typeof raw === "object" && !Array.isArray(raw) && "hooks" in raw && Object.keys(raw).every((key) => !(HOOK_EVENTS as readonly string[]).includes(key))) {
        raw = (raw as { hooks: unknown }).hooks;
    }
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return { problem: "issues", issues: [{ path: "hooks", problem: "not_a_list" }] };
    const read = readHooksConfig(raw);
    if (read.issues.length > 0) return { problem: "issues", issues: read.issues };
    return { hooks: read.config };
}
