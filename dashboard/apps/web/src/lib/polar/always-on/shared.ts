/**
 * Always-on Polar agents: what their triggers and limits are, and the few
 * decisions made from them. Pure and client-safe; the screen and the server
 * read one set of shapes.
 */

import { z } from "zod";
import { permissionRulesSchema, type PermissionRule } from "@/lib/polar/agents/permissions";
import {
    AGENT_DESCRIPTION_MAX,
    AGENT_INSTRUCTIONS_MAX,
    AGENT_NAME_MAX,
    normalizeAgentName
} from "@/lib/polar/agents/shared";

export const RUN_TRIGGERS = ["schedule", "message", "event", "webhook", "check", "manual", "task", "look"] as const;
export type RunTrigger = (typeof RUN_TRIGGERS)[number];
export const RUN_STATUSES = ["queued", "running", "done", "failed", "skipped"] as const;
export type RunStatus = (typeof RUN_STATUSES)[number];
export const AGENT_LEVELS = ["chat", "edit"] as const;
export type ShareLevel = (typeof AGENT_LEVELS)[number];
export type AgentAccess = "owner" | ShareLevel;
export type AgentState = "working" | "waiting" | "paused" | "off" | "idle";

export const PAUSE_REASONS = ["person", "failures", "edited"] as const;
export type PauseReason = (typeof PAUSE_REASONS)[number];

export const CODE_MODES = ["ask", "edits", "auto", "full"] as const;
export type CodeMode = (typeof CODE_MODES)[number];
export const DELIVERIES = ["pr", "merge"] as const;
export type Delivery = (typeof DELIVERIES)[number];

export const AVATARS = [
    "bot",
    "sales",
    "support",
    "research",
    "code",
    "inbox",
    "star",
    "bolt"
] as const;
export type Avatar = (typeof AVATARS)[number];

export const MIN_INTERVAL_FLOOR = 5;
export const RUNS_PER_DAY_MAX = 200;
export const FAILURES_BEFORE_PAUSE = 3;
export const NOTES_MAX = 100;
export const NOTE_NAME_MAX = 80;
export const NOTE_BODY_MAX = 4_000;
export const INPUT_MAX = 20_000;
export const EVENTS_MAX = 20;
export const GRANTS_MAX = 50;
/** Queued wakes one agent holds; further ones are dropped. */
export const QUEUE_MAX = 20;
/** A comment an agent leaves on a task. */
export const TASK_NOTE_MAX = 4_000;
/** `Comment.agent` of one: this, then the agent's name. */
export const AGENT_COMMENT_PREFIX = "agent:";

export const limitsSchema = z.object({
    minIntervalMinutes: z.number().int().min(MIN_INTERVAL_FLOOR).max(1440).default(15),
    runsPerDay: z.number().int().min(1).max(RUNS_PER_DAY_MAX).default(24),
    /** In US dollars over the last 24 hours, for what has a known price. */
    spendPerDay: z.number().min(0).max(1000).default(2),
    parallel: z.boolean().default(false)
});
export type Limits = z.infer<typeof limitsSchema>;

export const scheduleSchema = z.object({
    cron: z.string().trim().min(1).max(100),
    timezone: z.string().trim().min(1).max(64),
    /** The last day it fires, as an instant; null for no end. */
    until: z.string().datetime().nullable().default(null)
});

export const triggersSchema = z.object({
    schedule: scheduleSchema.nullable().default(null),
    events: z.array(z.string().trim().min(1).max(100)).max(EVENTS_MAX).default([]),
    webhook: z.boolean().default(false),
    /** Once a day it looks at what is open and proposes; off unless switched on. */
    lookAround: z.boolean().default(false),
    /** What a scheduled or event run is told to do; empty means its instructions. */
    task: z.string().max(INPUT_MAX).default("")
});
export type Triggers = z.infer<typeof triggersSchema>;

export const EMPTY_TRIGGERS: Triggers = { schedule: null, events: [], webhook: false, lookAround: false, task: "" };

/** Stored values, read whole: what no longer reads is the default. */
export function limitsOf(raw: unknown): Limits {
    return limitsSchema.catch(limitsSchema.parse({})).parse(raw ?? {});
}

export function triggersOf(raw: unknown): Triggers {
    return triggersSchema.catch(EMPTY_TRIGGERS).parse(raw ?? {});
}

const name = z.string().transform(normalizeAgentName).pipe(z.string().min(1).max(AGENT_NAME_MAX));

export const createSchema = z.object({
    name,
    description: z.string().trim().max(AGENT_DESCRIPTION_MAX).default(""),
    instructions: z.string().trim().min(1).max(AGENT_INSTRUCTIONS_MAX),
    avatar: z.enum(AVATARS).default("bot"),
    web: z.boolean().default(true)
});

/** What a change may carry; each field stands alone, so two screens editing
 *  different things do not undo each other. */
export const patchSchema = z
    .object({
        name,
        description: z.string().trim().max(AGENT_DESCRIPTION_MAX),
        instructions: z.string().trim().min(1).max(AGENT_INSTRUCTIONS_MAX),
        avatar: z.enum(AVATARS),
        web: z.boolean(),
        alwaysOn: z.boolean(),
        triggers: triggersSchema,
        limits: limitsSchema,
        permission: permissionRulesSchema,
        engine: z.string().trim().min(1).max(64),
        codeRepoId: z.string().uuid().nullable(),
        codeMode: z.enum(CODE_MODES),
        delivery: z.enum(DELIVERIES)
    })
    .partial()
    .strict();
export type AgentPatch = z.infer<typeof patchSchema>;

/** Fields anybody who can edit may change. The rest decide what runs as the
 *  owner, and stay the owner's. */
export const EDITOR_FIELDS = new Set<keyof AgentPatch>([
    "name",
    "description",
    "instructions",
    "avatar"
]);

export const noteSchema = z.object({
    name: z.string().trim().min(1).max(NOTE_NAME_MAX),
    body: z.string().trim().min(1).max(NOTE_BODY_MAX)
});

export const grantSchema = z.object({
    principalType: z.enum(["user", "team", "role"]),
    principalId: z.string().uuid(),
    level: z.enum(AGENT_LEVELS)
});

/** The highest of the levels somebody is granted; null for none. */
export function highestLevel(levels: readonly string[]): ShareLevel | null {
    if (levels.includes("edit")) return "edit";
    return levels.includes("chat") ? "chat" : null;
}

/** A tool's mode as it may run for an agent: one with "ask" or "deny" rules
 *  never skips permissions, since skipping would pass over them. */
export function codeModeFor(mode: string, rules: readonly PermissionRule[]): CodeMode {
    const stored = CODE_MODES.includes(mode as CodeMode) ? (mode as CodeMode) : "edits";
    return stored === "full" && rules.some((rule) => rule.effect !== "allow") ? "edits" : stored;
}

export function agentState(agent: {
    alwaysOn: boolean;
    paused: boolean;
    working: number;
    waiting: number;
}): AgentState {
    if (agent.working > 0) return "working";
    if (agent.waiting > 0) return "waiting";
    if (!agent.alwaysOn) return "off";
    return agent.paused ? "paused" : "idle";
}

/** Triggers a person starts by hand; the pause and the day's limits are about
 *  the others. */
export function byHand(trigger: string): boolean {
    return trigger === "message" || trigger === "manual" || trigger === "task";
}

export type Admission =
    | { ok: true; notBefore: Date | null }
    | { ok: false; reason: "off" | "paused" | "runs" | "spend" };

/**
 * Whether one wake may be queued, and from when. Automatic wakes need the agent
 * on and not paused, stay under the day's runs and spending, and are held to
 * the minimum interval since the last automatic one; by hand only the pause
 * stops it.
 */
export function admitWake(input: {
    trigger: RunTrigger;
    alwaysOn: boolean;
    paused: boolean;
    limits: Limits;
    runsToday: number;
    spentToday: number;
    lastAutomaticAt: Date | null;
    now: Date;
}): Admission {
    const { trigger, limits, now } = input;
    if (byHand(trigger))
        return input.paused ? { ok: false, reason: "paused" } : { ok: true, notBefore: null };
    if (!input.alwaysOn) return { ok: false, reason: "off" };
    if (input.paused) return { ok: false, reason: "paused" };
    if (input.runsToday >= limits.runsPerDay) return { ok: false, reason: "runs" };
    if (limits.spendPerDay > 0 && input.spentToday >= limits.spendPerDay)
        return { ok: false, reason: "spend" };
    const earliest = input.lastAutomaticAt
        ? new Date(input.lastAutomaticAt.getTime() + limits.minIntervalMinutes * 60_000)
        : null;
    return { ok: true, notBefore: earliest && earliest > now ? earliest : null };
}

/** The ready-made starting points of the new agent form; their words are in
 *  the catalog under `alwaysOn.starts.<id>`. */
export const STARTING_POINTS: readonly {
    id: "sales" | "support" | "research" | "code" | "inbox";
    avatar: Avatar;
}[] = [
    { id: "sales", avatar: "sales" },
    { id: "support", avatar: "support" },
    { id: "research", avatar: "research" },
    { id: "code", avatar: "code" },
    { id: "inbox", avatar: "inbox" }
];

export interface NoteView {
    id: string;
    name: string;
    body: string;
    updatedAt: string;
}

export interface RunView {
    id: string;
    trigger: string;
    status: string;
    input: string;
    summary: string;
    error: string | null;
    threadId: string | null;
    sessionId: string | null;
    /** The task it was given, when it was one. */
    taskId: string | null;
    createdAt: string;
    finishedAt: string | null;
    unread: boolean;
}

export interface ApprovalView {
    id: string;
    title: string;
    tool: string;
    detail: string;
    createdAt: string;
}

export interface GrantView {
    principalType: "user" | "team" | "role";
    principalId: string;
    name: string;
    level: ShareLevel;
}

export interface AgentRow {
    id: string;
    name: string;
    avatar: string;
    engine: string;
    access: AgentAccess;
    state: AgentState;
    unread: boolean;
    /** The newest chat of the person's with it, to open from the list. */
    threadId: string | null;
}

export interface AgentDetail extends AgentRow {
    description: string;
    instructions: string;
    web: boolean;
    alwaysOn: boolean;
    paused: boolean;
    pausedReason: string | null;
    triggers: Triggers;
    limits: Limits;
    permission: PermissionRule[];
    codeRepoId: string | null;
    codeMode: CodeMode;
    delivery: Delivery;
    webhookPath: string | null;
    nextRunAt: string | null;
    checkBackAt: string | null;
    /** The day's limit it has reached, and when it starts by itself again. */
    limit: { reason: "runs" | "spend"; resumesAt: string } | null;
    runs: RunView[];
    approvals: ApprovalView[];
    notes: NoteView[];
    grants: GrantView[];
}
