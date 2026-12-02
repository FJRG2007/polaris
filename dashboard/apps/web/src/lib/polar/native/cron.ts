/**
 * Claude Code's session-scoped scheduled prompts - `CronCreate`, `CronDelete`
 * and `CronList` (https://code.claude.com/docs/en/scheduled-tasks) - for the
 * native engine.
 *
 * A job is a standard 5-field cron expression in the machine's local time and
 * a prompt. It lives only as long as the session: the agent's prompt loop asks
 * `dueCrons` once a minute and runs each due prompt as a turn of its own,
 * only while no turn is running, so a scheduled prompt never cuts into work.
 * A recurring job ends on its own after `CRON_RECURRING_DAYS`; a one-shot one
 * after it fires. At most `CRONS_MOST` at a time.
 *
 * Imports only types from `tools.ts`. Server-free.
 */

import { z } from "zod";
import type { NativeTool, SessionState, ToolOutput } from "@/lib/polar/native/tools";

export const CRONS_MOST = 50;
export const CRON_RECURRING_DAYS = 7;

export interface CronJob {
    readonly id: string;
    readonly cron: string;
    readonly prompt: string;
    readonly recurring: boolean;
    readonly createdAt: number;
    /** The minute it last fired, so a minute fires once. */
    lastFired: number | null;
}

const fail = (text: string): ToolOutput => ({ text, isError: true });
const ok = (text: string): ToolOutput => ({ text });

const RANGES: readonly [number, number][] = [
    [0, 59],
    [0, 23],
    [1, 31],
    [1, 12],
    [0, 7]
];

/** One field as the set of values it allows, or null when it does not read. */
function field(text: string, [low, high]: [number, number]): Set<number> | null {
    const out = new Set<number>();
    for (const part of text.split(",")) {
        const step = /^(.+?)(?:\/(\d+))?$/.exec(part);
        if (!step) return null;
        const every = step[2] ? Number(step[2]) : 1;
        if (every < 1) return null;
        let from: number;
        let to: number;
        if (step[1] === "*") [from, to] = [low, high];
        else {
            const range = /^(\d+)(?:-(\d+))?$/.exec(step[1]!);
            if (!range) return null;
            from = Number(range[1]);
            to = range[2] ? Number(range[2]) : step[2] ? high : from;
        }
        if (from < low || to > high || from > to) return null;
        for (let value = from; value <= to; value += every) out.add(value);
    }
    return out;
}

export interface CronSchedule {
    readonly minutes: Set<number>;
    readonly hours: Set<number>;
    readonly days: Set<number>;
    readonly months: Set<number>;
    readonly weekdays: Set<number>;
    readonly anyDay: boolean;
    readonly anyWeekday: boolean;
}

/** A 5-field cron expression, or null when it does not read. Pure. */
export function parseCron(expression: string): CronSchedule | null {
    const parts = expression.trim().split(/\s+/);
    if (parts.length !== 5) return null;
    const sets = parts.map((part, index) => field(part, RANGES[index]!));
    if (sets.some((set) => set === null)) return null;
    const [minutes, hours, days, months, weekdays] = sets as Set<number>[];
    // 7 is Sunday as well as 0.
    if (weekdays!.has(7)) weekdays!.add(0);
    return { minutes: minutes!, hours: hours!, days: days!, months: months!, weekdays: weekdays!, anyDay: parts[2] === "*", anyWeekday: parts[4] === "*" };
}

/** Whether the schedule fires in the minute `at` falls in (local time). Pure. */
export function cronMatches(schedule: CronSchedule, at: Date): boolean {
    if (!schedule.minutes.has(at.getMinutes()) || !schedule.hours.has(at.getHours()) || !schedule.months.has(at.getMonth() + 1)) return false;
    const day = schedule.days.has(at.getDate());
    const weekday = schedule.weekdays.has(at.getDay());
    // Standard cron: both restricted means either may match.
    if (schedule.anyDay && schedule.anyWeekday) return true;
    if (schedule.anyDay) return weekday;
    if (schedule.anyWeekday) return day;
    return day || weekday;
}

/** The prompts due now, in creation order; marks them fired and forgets the
 *  one-shot and expired ones. */
export function dueCrons(state: SessionState, now: number = Date.now()): string[] {
    const minute = Math.floor(now / 60_000);
    const due: string[] = [];
    for (const [id, job] of state.crons) {
        if (job.recurring && now - job.createdAt > CRON_RECURRING_DAYS * 86_400_000) {
            state.crons.delete(id);
            continue;
        }
        const schedule = parseCron(job.cron);
        if (!schedule || job.lastFired === minute || !cronMatches(schedule, new Date(now))) continue;
        job.lastFired = minute;
        due.push(job.prompt);
        if (!job.recurring) state.crons.delete(id);
    }
    return due;
}

const createInput = z.object({
    cron: z.string().trim().min(9).max(100).describe('A standard 5-field cron expression in local time: minute hour day-of-month month day-of-week, e.g. "*/5 * * * *" for every five minutes.'),
    prompt: z.string().trim().min(1).max(10_000).describe("The prompt to run each time it fires, as if the user typed it."),
    recurring: z.boolean().optional().describe(`Default true: fire on every match until deleted (it ends by itself after ${CRON_RECURRING_DAYS} days). false fires once.`)
});

export const cronCreateTool: NativeTool<z.infer<typeof createInput>> = {
    name: "CronCreate",
    description: [
        "Schedules a prompt to run later in this session, once or on a recurring cron schedule (local time). It runs only while the session is open and idle, as a turn of its own.",
        `Use it when the user asks to check, repeat or remind something on a schedule. At most ${CRONS_MOST} at a time; recurring ones end after ${CRON_RECURRING_DAYS} days. List them with CronList, cancel with CronDelete.`
    ].join("\n"),
    schema: createInput,
    gate: "none",
    writes: false,
    async run(input, { state }) {
        if (!parseCron(input.cron)) return fail(`"${input.cron}" is not a 5-field cron expression (minute hour day-of-month month day-of-week).`);
        if (state.crons.size >= CRONS_MOST) return fail(`${CRONS_MOST} scheduled prompts already exist. Delete one with CronDelete first.`);
        const id = `cron_${state.nextCron++}`;
        state.crons.set(id, { id, cron: input.cron, prompt: input.prompt, recurring: input.recurring ?? true, createdAt: Date.now(), lastFired: null });
        return ok(`Scheduled ${id}: "${input.cron}"${input.recurring === false ? " (once)" : ""}. It runs while this session is open and idle.`);
    }
};

const deleteInput = z.object({ id: z.string().trim().min(1).max(40).describe("The id CronCreate returned.") });

export const cronDeleteTool: NativeTool<z.infer<typeof deleteInput>> = {
    name: "CronDelete",
    description: "Cancels a scheduled prompt of this session by its id.",
    schema: deleteInput,
    gate: "none",
    writes: false,
    async run(input, { state }) {
        if (!state.crons.delete(input.id)) return fail(`No scheduled prompt with id ${input.id}.`);
        return ok(`Cancelled ${input.id}.`);
    }
};

export const cronListTool: NativeTool<Record<string, never>> = {
    name: "CronList",
    description: "Lists this session's scheduled prompts with their ids and schedules.",
    schema: z.object({}) as unknown as z.ZodType<Record<string, never>>,
    gate: "none",
    writes: false,
    async run(_input, { state }) {
        if (state.crons.size === 0) return ok("No scheduled prompts.");
        return ok([...state.crons.values()].map((job) => `${job.id} "${job.cron}"${job.recurring ? "" : " (once)"}: ${job.prompt.slice(0, 200)}`).join("\n"));
    }
};

export const CRON_TOOLS = [cronCreateTool, cronDeleteTool, cronListTool] as const;
