/**
 * What the overload guard on a machine says about itself, and what Polaris asks
 * of it. The guard is `crates/polaris-hostd/src/guard.rs`; these are its shapes.
 *
 * Pure, so what is worth telling somebody can be asserted without a machine.
 */

import { z } from "zod";

/** Whether a service may be restarted to save the server it runs on. */
export const OVERLOAD_PRIORITIES = ["normal", "first", "never"] as const;
export const overloadPrioritySchema = z.enum(OVERLOAD_PRIORITIES);
export type OverloadPriority = z.infer<typeof overloadPrioritySchema>;

/** The stored column; anything unknown is the default. */
export function overloadPriorityOf(stored: string | null | undefined): OverloadPriority {
    const parsed = overloadPrioritySchema.safeParse(stored);
    return parsed.success ? parsed.data : "normal";
}

/** What a person chooses for one server. */
export const guardChoiceSchema = z.object({ enabled: z.boolean(), restart: z.boolean() }).strict();
export type GuardChoice = z.infer<typeof guardChoiceSchema>;

/** On, for every server nobody has configured. */
export const DEFAULT_CHOICE: GuardChoice = { enabled: true, restart: true };

const policySchema = z.object({
    enabled: z.boolean(),
    restart: z.boolean(),
    protect: z.array(z.string()).default([]),
    expendable: z.array(z.string()).default([])
});
export type GuardPolicy = z.infer<typeof policySchema>;

const eventSchema = z.object({
    seq: z.number().int(),
    at: z.number(),
    kind: z.enum([
        "memory-held",
        "cpu-held",
        "released",
        "restarted",
        "query-stopped",
        "went-down",
        "helpless"
    ]),
    container: z.string().nullable(),
    project: z.string().nullable(),
    used: z.number(),
    limit: z.number(),
    memoryAvailable: z.number(),
    memoryTotal: z.number(),
    /** Whose query it was: the database's user and name. */
    detail: z.string().optional()
});
export type GuardEvent = z.infer<typeof eventSchema>;

const holdSchema = z.object({
    container: z.string(),
    project: z.string().nullable(),
    limit: z.number(),
    since: z.number()
});

const statusSchema = z.object({
    at: z.number(),
    policy: policySchema,
    machine: z.object({
        memoryTotal: z.number(),
        memoryAvailable: z.number(),
        memoryStall: z.number().nullable(),
        cpuStall: z.number().nullable(),
        cores: z.number()
    }),
    reserve: z.number(),
    state: z.object({
        events: z.array(eventSchema),
        memoryHolds: z.record(z.string(), holdSchema),
        cpuHolds: z.record(z.string(), holdSchema)
    })
});
export type GuardStatus = z.infer<typeof statusSchema>;

export function parseGuardStatus(raw: unknown): GuardStatus | null {
    const parsed = statusSchema.safeParse(raw);
    return parsed.success ? parsed.data : null;
}

/** The status a server printed, among whatever else the command said. */
export function guardStatusFromOutput(said: string): GuardStatus | null {
    const line = said
        .split("\n")
        .map((row) => row.trim())
        .find((row) => row.startsWith("{"));
    if (!line) return null;
    try {
        return parseGuardStatus(JSON.parse(line));
    } catch {
        return null;
    }
}

/** A guard writes every 20 seconds; one this quiet has stopped. */
export const STALE_SECONDS = 120;

export function isStale(status: GuardStatus, now: number): boolean {
    return now / 1000 - status.at > STALE_SECONDS;
}

/** Whether two policies ask for the same, whatever order the names come in. */
export function samePolicy(left: GuardPolicy, right: GuardPolicy): boolean {
    const names = (list: readonly string[]) => [...list].sort().join(",");
    return (
        left.enabled === right.enabled &&
        left.restart === right.restart &&
        names(left.protect) === names(right.protect) &&
        names(left.expendable) === names(right.expendable)
    );
}

/** How old an event may be the first time a machine is looked at and still be
 *  news: a guard that ran for a week unread does not replay the week. */
const FIRST_LOOK_SECONDS = 3600;

/**
 * The events nobody was told about, given the last one that was.
 *
 * `told` higher than anything the guard has means it started over (a new server,
 * a cleared volume), so everything it has is new. Being let go is good news and
 * is only shown, never told.
 */
export function unreadEvents(
    status: GuardStatus,
    told: number | null,
    now: number
): GuardEvent[] {
    const { events } = status.state;
    const latest = Math.max(0, ...events.map((event) => event.seq));
    const from = told === null || told > latest ? null : told;
    return events.filter(
        (event) =>
            event.kind !== "released" &&
            (from === null ? now / 1000 - event.at < FIRST_LOOK_SECONDS : event.seq > from)
    );
}
