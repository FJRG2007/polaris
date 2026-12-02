/**
 * What a scheduled session is saved from, and how the screen shows one: the
 * part of `session-schedules.ts` a client component may import.
 */

import { z } from "zod";
import * as core from "@polaris/core";

/** Longest prompt a schedule keeps: an instruction, not a document. */
export const SESSION_SCHEDULE_PROMPT_MAX = 8000;

/** How many schedules one repository may keep. */
export const SESSION_SCHEDULES_PER_REPO = 20;

export const SESSION_SCHEDULE_RUN_STATUSES = ["started", "queued", "skipped", "failed"] as const;
export type SessionScheduleRunStatus = (typeof SESSION_SCHEDULE_RUN_STATUSES)[number];

/** What a schedule is saved from. */
export const sessionScheduleInputSchema = z.object({
    id: z.string().uuid().optional(),
    repoId: z.string().uuid(),
    cli: core.agentCliIdSchema,
    schedule: core.cronExpression,
    timezone: z
        .string()
        .trim()
        .max(64)
        .default("UTC")
        .refine(
            (value) => value !== core.AUTOMATIC_TIME_ZONE && core.isTimeZone(value),
            "That is not a time zone this server knows"
        ),
    prompt: z
        .string()
        .trim()
        .min(1, "A prompt is required")
        .max(SESSION_SCHEDULE_PROMPT_MAX)
        .refine((value) => !value.includes(String.fromCharCode(0)), "The prompt cannot contain a NUL character"),
    enabled: z.boolean().default(true)
});
export type SessionScheduleInput = z.infer<typeof sessionScheduleInputSchema>;

/** One firing as the screen shows it. */
export interface SessionScheduleRunView {
    readonly id: string;
    readonly status: SessionScheduleRunStatus;
    readonly sessionId: string | null;
    readonly error: string | null;
    readonly at: string;
}

/** A schedule as the screen shows it. */
export interface SessionScheduleView {
    readonly id: string;
    readonly cli: string;
    readonly schedule: string;
    readonly scheduleText: string;
    readonly timezone: string;
    readonly prompt: string;
    readonly enabled: boolean;
    readonly nextRunAt: string | null;
    readonly lastRunAt: string | null;
    readonly runs: readonly SessionScheduleRunView[];
}

// ---------------------------------------------------------------------------
// A person's own scheduled tasks ("My scheduled tasks" in Polar)
// ---------------------------------------------------------------------------

/** How many scheduled tasks one person keeps, across every repository. */
export const PERSONAL_SCHEDULES_MAX = 50;

/** Firings a task's history shows. */
export const SCHEDULE_HISTORY_SHOWN = 30;

/** Run once at a moment, or on a cron schedule. */
export const SCHEDULE_KINDS = ["once", "recurring"] as const;
export type ScheduleKind = (typeof SCHEDULE_KINDS)[number];

/** A fresh session for every firing, or a message into one that exists. */
export const SCHEDULE_TARGETS = ["new", "session"] as const;
export type ScheduleTarget = (typeof SCHEDULE_TARGETS)[number];

/** Every way a firing can end, a run-once delivered into a session included. */
export const PERSONAL_RUN_STATUSES = ["started", "queued", "delivered", "skipped", "failed"] as const;
export type PersonalRunStatus = (typeof PERSONAL_RUN_STATUSES)[number];

/** Why a task stopped for good. */
export const SCHEDULE_END_REASONS = ["fired", "invalid", "target_gone"] as const;
export type ScheduleEndReason = (typeof SCHEDULE_END_REASONS)[number];

/** A wall-clock reading as a `datetime-local` input gives it. */
const LOCAL_DATE_TIME = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/;

/** A `YYYY-MM-DDTHH:mm` reading split into its parts, or null. Pure. */
export function readLocalDateTime(
    value: string
): { year: number; month: number; day: number; hours: number; minutes: number } | null {
    const match = LOCAL_DATE_TIME.exec(value);
    if (!match) return null;
    const [year, month, day, hours, minutes] = match.slice(1).map(Number) as [number, number, number, number, number];
    if (month < 1 || month > 12 || day < 1 || day > 31 || hours > 23 || minutes > 59) return null;
    return { year, month, day, hours, minutes };
}

const timeZoneField = z
    .string()
    .trim()
    .max(64)
    .default("UTC")
    .refine(
        (value) => value !== core.AUTOMATIC_TIME_ZONE && core.isTimeZone(value),
        "That is not a time zone this server knows"
    );

const promptField = z
    .string()
    .trim()
    .min(1, "A prompt is required")
    .max(SESSION_SCHEDULE_PROMPT_MAX)
    .refine((value) => !value.includes(String.fromCharCode(0)), "The prompt cannot contain a NUL character");

/** What one of the person's own tasks is saved from. */
export const personalScheduleInputSchema = z
    .object({
        id: z.string().uuid().optional(),
        name: z.string().trim().max(80).default(""),
        kind: z.enum(SCHEDULE_KINDS),
        /** For `recurring`. */
        schedule: z.string().trim().max(120).default(""),
        /** For `once`: the reading on the clock of `timezone`. */
        runAt: z.string().trim().max(16).default(""),
        timezone: timeZoneField,
        target: z.enum(SCHEDULE_TARGETS),
        /** For `new`: where it starts; null is a workspace with nothing checked out. */
        repoId: z.string().uuid().nullable().default(null),
        cli: core.agentCliIdSchema.optional(),
        /** For `session`: which of their sessions it fires into. */
        sessionId: z.string().uuid().nullable().default(null),
        prompt: promptField,
        enabled: z.boolean().default(true),
        notify: z.boolean().default(true)
    })
    .strict()
    .superRefine((value, context) => {
        if (value.kind === "recurring" && !core.cronExpression.safeParse(value.schedule).success)
            context.addIssue({ code: "custom", path: ["schedule"], message: "That is not a schedule" });
        if (value.kind === "once" && !readLocalDateTime(value.runAt))
            context.addIssue({ code: "custom", path: ["runAt"], message: "Pick a date and a time" });
        if (value.target === "new" && !value.cli)
            context.addIssue({ code: "custom", path: ["cli"], message: "Pick an agent" });
        if (value.target === "session" && !value.sessionId)
            context.addIssue({ code: "custom", path: ["sessionId"], message: "Pick a session" });
    });
export type PersonalScheduleInput = z.infer<typeof personalScheduleInputSchema>;

/** What the list's buttons send. */
export const personalScheduleActionSchema = z.discriminatedUnion("action", [
    z.object({ action: z.literal("enable"), id: z.string().uuid(), enabled: z.boolean() }).strict(),
    z.object({ action: z.literal("delete"), id: z.string().uuid() }).strict(),
    z.object({ action: z.literal("fire"), id: z.string().uuid() }).strict()
]);

/** One firing as "My scheduled tasks" shows it. */
export interface PersonalRunView {
    readonly id: string;
    readonly status: PersonalRunStatus;
    readonly trigger: "schedule" | "manual";
    readonly sessionId: string | null;
    readonly error: string | null;
    readonly at: string;
    readonly finishedAt: string | null;
    readonly outcome: "done" | "failed" | null;
}

/** One of the person's tasks as their screen shows it. */
export interface PersonalScheduleView {
    readonly id: string;
    readonly name: string;
    readonly kind: ScheduleKind;
    readonly schedule: string;
    readonly scheduleText: string;
    /** For a run-once task: the moment, as an instant. */
    readonly runOnceAt: string | null;
    readonly timezone: string;
    readonly target: ScheduleTarget;
    readonly repoId: string | null;
    readonly repoFullName: string;
    readonly cli: string;
    readonly sessionId: string | null;
    readonly sessionTitle: string;
    readonly prompt: string;
    readonly enabled: boolean;
    readonly notify: boolean;
    readonly endedReason: ScheduleEndReason | null;
    readonly nextRunAt: string | null;
    readonly lastRunAt: string | null;
    readonly lastRun: PersonalRunView | null;
}
