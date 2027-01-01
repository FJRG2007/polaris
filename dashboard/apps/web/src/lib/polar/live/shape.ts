/**
 * The live view of every Code session, as both sides read it: the states a
 * list is filtered by, where a page goes on, what each agent reports, and what
 * is masked before any output is shown.
 *
 * Client-safe: no server imports.
 */

import { z } from "zod";
import { redactSecrets } from "@/lib/redact-secrets";
import type { SessionTodo } from "@/lib/agents/session-asks";
import type { SubagentNode } from "@/lib/agents/session-subagents";
import type { BackgroundTask } from "@/lib/agents/session-background";
import type { SessionActivity } from "@/lib/polar/code-activity-shape";
import type { PendingPermission } from "@/lib/agents/session-permissions";

export const LIVE_PAGE = 30;

/** In the order a list shows them: whoever waits for the person comes first. */
export const LIVE_STATES = ["waiting", "working", "failed", "finished"] as const;
export type LiveSessionState = (typeof LIVE_STATES)[number];

export const liveQuerySchema = z
    .object({
        state: z.enum(LIVE_STATES).optional(),
        repo: z.string().uuid().optional(),
        agent: z
            .string()
            .regex(/^[a-z0-9][a-z0-9-]{0,39}$/)
            .optional(),
        cursor: z.string().max(200).optional()
    })
    .strict();
export type LiveQuery = z.infer<typeof liveQuerySchema>;

export const liveSessionSchema = z.object({ sessionId: z.string().uuid() }).strict();
export const liveOutputSchema = z
    .object({ sessionId: z.string().uuid(), taskId: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/) })
    .strict();

export function liveStateOf(facts: {
    state: string;
    turnFailed: boolean;
    asking: boolean;
}): LiveSessionState {
    if (facts.state === "failed") return "failed";
    if (facts.state === "stopped") return "finished";
    if (facts.state === "waiting" || facts.asking) return "waiting";
    if (facts.state === "idle") return facts.turnFailed ? "failed" : "finished";
    return "working";
}

/** Where the next page starts: which state's group, and after which session. */
export interface LiveCursor {
    readonly group: number;
    /** `sessionCursor` of the last session read in that group, or empty for its
     *  start. */
    readonly after: string;
}

export function writeLiveCursor(cursor: LiveCursor): string {
    return `${cursor.group}~${cursor.after}`;
}

export function readLiveCursor(value: string): LiveCursor | null {
    const match = /^([0-3])~(.*)$/.exec(value);
    return match ? { group: Number(match[1]), after: match[2]! } : null;
}

export interface EngineSupport {
    readonly subagents: boolean;
    readonly tokens: boolean;
    readonly tasks: boolean;
    readonly background: boolean;
    readonly output: boolean;
}

const NOTHING: EngineSupport = {
    subagents: false,
    tokens: false,
    tasks: false,
    background: false,
    output: false
};

/** What each agent's own reports carry, as Polaris reads them today. Never
 *  more than that: a part not listed here is shown as not reported. */
const SUPPORT: Readonly<Record<string, EngineSupport>> = {
    claude: { subagents: true, tokens: true, tasks: true, background: true, output: true },
    "polaris-native": { ...NOTHING, subagents: true, tasks: true, background: true },
    codex: { ...NOTHING, tasks: true }
};

export function engineSupport(cli: string): EngineSupport {
    return SUPPORT[cli] ?? NOTHING;
}

const BARE_TOKEN = /\b(gh[pousr]_[A-Za-z0-9_]{8,}|github_pat_[A-Za-z0-9_]{8,}|sk-[A-Za-z0-9_-]{16,}|xox[abprs]-[A-Za-z0-9-]{10,}|AKIA[0-9A-Z]{16})/g;
const BEARER = /\b(Bearer|token)\s+[A-Za-z0-9._~+/-]{16,}=*/gi;

/** A command or its output with what opens something masked. */
export function scrubOutput(text: string): string {
    return redactSecrets(text).replace(BARE_TOKEN, "[redacted]").replace(BEARER, "$1 [redacted]");
}

export interface LiveRow {
    readonly id: string;
    readonly title: string;
    readonly repo: string;
    readonly cli: string;
    readonly agent: string;
    readonly model: string | null;
    readonly state: LiveSessionState;
    /** Whether it can still be told something. */
    readonly live: boolean;
    readonly startedAt: string;
    /** Null while it is working or waiting. */
    readonly endedAt: string | null;
    readonly added: number | null;
    readonly removed: number | null;
    /** The tool it is asking to use, while it waits. */
    readonly asking: string | null;
    readonly step: SessionActivity["step"];
    readonly plan: SessionActivity["plan"];
    /** The last line it reported, when no step says more. */
    readonly detail: string;
    readonly subagentsRunning: number;
}

export interface LivePage {
    readonly rows: readonly LiveRow[];
    readonly next: string | null;
}

export type LiveSubagent = Omit<SubagentNode, "transcriptPath"> & {
    readonly tokens: number | null;
};

export interface LiveDetail {
    readonly row: LiveRow;
    readonly canManage: boolean;
    readonly permission: PendingPermission | null;
    readonly subagents: readonly LiveSubagent[];
    readonly todos: readonly SessionTodo[];
    readonly tasks: readonly BackgroundTask[];
    readonly support: EngineSupport;
}

export type LiveOutput =
    | { readonly kind: "output"; readonly text: string; readonly cut: boolean }
    /** The agent never said where this one writes. */
    | { readonly kind: "unreported" }
    | { readonly kind: "unavailable" };
