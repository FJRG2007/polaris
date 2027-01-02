/**
 * Whether one side of a repository's CI is unavailable, and what Polaris does
 * about it. Pure: the signals are gathered elsewhere.
 *
 * Nothing here covers GitHub Actions being fully down. Both sides get their jobs
 * from that service, so the choice only matters while it still hands them out.
 */

import { z } from "zod";
import type { CiMode } from "./runner-choice.js";

export const ACTIONS_LEVELS = ["ok", "degraded", "down"] as const;
export type ActionsLevel = (typeof ACTIONS_LEVELS)[number];

/** Observations in a row before the level rises, and before it falls. Falling
 *  takes longer, so a flapping service does not move jobs back and forth. */
export const WORSE_AFTER = 2;
export const BETTER_AFTER = 5;
/** How long a job waits for a machine before it counts as not being served. */
export const UNSERVED_AFTER_MS = 10 * 60 * 1000;

const statusFeedSchema = z.object({
    components: z
        .array(z.object({ name: z.string().max(200), status: z.string().max(40), updated_at: z.string().max(40) }))
        .max(100)
});

export interface FeedReading {
    readonly level: ActionsLevel;
    /** When GitHub last changed it: the same for the whole incident step. */
    readonly changedAt: number;
}

const FEED_LEVELS: Record<string, ActionsLevel> = {
    operational: "ok",
    under_maintenance: "degraded",
    degraded_performance: "degraded",
    partial_outage: "degraded",
    major_outage: "down"
};

/** GitHub's status page about its Actions component, or null when the answer
 *  does not say (unreadable, or a status nobody documented). */
export function readStatusFeed(body: unknown): FeedReading | null {
    const parsed = statusFeedSchema.safeParse(body);
    const actions = parsed.success ? parsed.data.components.find((entry) => entry.name === "Actions") : undefined;
    const level = actions ? FEED_LEVELS[actions.status] : undefined;
    return actions && level ? { level, changedAt: Math.floor(Date.parse(actions.updated_at) / 1000) || 0 } : null;
}

export interface ActionsHealth {
    readonly level: ActionsLevel;
    readonly since: number;
    /** Readings in a row that disagree with `level`, and what the last one said. */
    readonly against: number;
    readonly toward: ActionsLevel;
}

export const HEALTHY: ActionsHealth = { level: "ok", since: 0, against: 0, toward: "ok" };

const rank = (level: ActionsLevel) => ACTIONS_LEVELS.indexOf(level);

/**
 * The next state after one observation. `feed` is null when the status page said
 * nothing; `unserved` is the repository's own evidence, which outranks a status
 * page that still says everything is fine. With neither, nothing changes: not
 * knowing is not recovery.
 */
export function observeActions(
    held: ActionsHealth,
    seen: { feed: ActionsLevel | null; unserved: boolean },
    now: number
): ActionsHealth {
    let level = seen.feed;
    if (seen.unserved && (level === null || level === "ok")) level = "degraded";
    if (level === null) return held;
    if (level === held.level) return { ...held, against: 0, toward: level };
    const worse = rank(level) > rank(held.level);
    const sameWay = held.against > 0 && rank(held.toward) > rank(held.level) === worse;
    const against = sameWay ? held.against + 1 : 1;
    if (against < (worse ? WORSE_AFTER : BETTER_AFTER)) return { ...held, against, toward: level };
    return { level, since: now, against: 0, toward: level };
}

export interface QueuedJob {
    readonly name: string;
    readonly status: string;
    readonly conclusion: string | null;
    readonly labels: readonly string[];
    readonly createdAt: number;
}

const HOSTED = /^(ubuntu|windows|macos)-/;

const waitingTooLong = (job: QueuedJob, now: number) =>
    job.status === "queued" && now - job.createdAt >= UNSERVED_AFTER_MS;

/** A job waiting too long for one of GitHub's machines. */
export function unservedByGithub(jobs: readonly QueuedJob[], now: number): boolean {
    return jobs.some((job) => waitingTooLong(job, now) && job.labels.some((label) => HOSTED.test(label)));
}

/** The pick job, which has to run again for a run to change sides. */
const PICK_NAME = "polaris-pick";
const NOT_STARTED = new Set(["queued", "waiting", "pending"]);

/**
 * What to do with a run whose jobs wait for runners that are down. `move`:
 * cancel it and run it again, which the pick then sends to GitHub. Only when
 * nothing but the pick has done anything, so that no step of the workflow
 * happens twice. `tell`: it did some of its work, so only a person can decide.
 */
export function strandedRun(jobs: readonly QueuedJob[], labels: readonly string[], now: number): "move" | "tell" | null {
    const stranded = jobs.some(
        (job) => waitingTooLong(job, now) && job.labels.some((label) => labels.includes(label))
    );
    // Something of this run being served right now means it is only queued.
    if (!stranded || jobs.some((job) => job.status === "in_progress")) return null;
    const untouched = jobs.every(
        (job) => job.name === PICK_NAME || NOT_STARTED.has(job.status) || job.conclusion === "skipped"
    );
    return untouched ? "move" : "tell";
}

/** The two questions the screen asks, held as the one mode in the variable. */
export const CI_PREFERENCES = ["github", "polaris", "shorter"] as const;
export type CiPreference = (typeof CI_PREFERENCES)[number];

export function ciPreference(mode: CiMode): { prefer: CiPreference; fallback: boolean } {
    if (mode === "github") return { prefer: "github", fallback: false };
    if (mode === "failover") return { prefer: "github", fallback: true };
    return { prefer: mode === "primary" ? "polaris" : "shorter", fallback: true };
}

/** The other way round. Only GitHub-first can do without a fallback: jobs sent
 *  to runners that are down go to GitHub. */
export function ciModeFor(prefer: CiPreference, fallback: boolean): CiMode {
    if (prefer === "polaris") return "primary";
    if (prefer === "shorter") return "balance";
    return fallback ? "failover" : "github";
}
