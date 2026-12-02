/**
 * Polaris runs its own schedule.
 *
 * Everything else that happens on a timer here already does - the WAF sentinel,
 * the analytics roll-up, alarm evaluation, domain health, the runner reconciler -
 * all started from `instrumentation.ts` when the server comes up. Scheduled work
 * was the exception: it lived behind `/api/cron/*` and only happened if somebody
 * had set a secret and pointed a scheduler at it, which meant that on an ordinary
 * install a backup plan was a promise nothing kept.
 *
 * One interval for the lot of it, following the update watcher rather than the
 * one-timer-per-poller shape: six more timers would be six more things to reason
 * about, and each job knows how often it wants to run anyway. The tick is cheap -
 * it looks at six numbers and usually does nothing. The one exception is a job that
 * asks for less than a tick - waking a sleeping service, which somebody is waiting
 * on - and those few get a second, shorter interval of their own.
 *
 * Nothing here decides what the work is. Each job is a call into the service that
 * owns it; this file owns only when.
 */

import { runInPass, type JobContext } from "./job-context";
import { runJobBody, scheduledJobs, SCHEDULED_JOBS, type ScheduledJob } from "./jobs";

/** How often the table is looked at. The floor on any job's cadence but the few
 *  that ask for less, which are looked at on their own shorter interval. */
const TICK_MS = Number(process.env.POLARIS_CRON_TICK_MS) || 60_000;

/** The shortest that shorter interval may be, whatever a job asks for. */
const QUICK_TICK_FLOOR_MS = 1_000;

/** The longest the shorter interval is, so a job that asks for less than a tick
 *  is looked at that often even when none of Polaris' own does. */
const APP_QUICK_MS = 15_000;

/** Long enough that boot is over. The first pass on a fresh instance can be the
 *  heaviest one it ever runs - everything is overdue at once - and competing with
 *  the rest of startup for it helps nobody. */
const FIRST_PASS_MS = 45_000;

/** How long a pass may run when its job names no time of its own and holds no
 *  lease to take one from. */
const DEFAULT_TIMEOUT_MS = 10 * 60 * 1000;

/** The longest any pass may run. The slowest real job - a backup sweep - bounds
 *  itself at twenty minutes, so this only ever fires for work that is not coming
 *  back. */
const MAX_TIMEOUT_MS = 30 * 60 * 1000;

/** How long an aborted pass that never ended keeps its job from starting again.
 *  An abort is a request: work that does not honor it is still running, and a
 *  second copy beside it is the pile-up this file exists to prevent. Past this
 *  the job is started anyway, so one wedged promise cannot retire it for good. */
const ABANDONED_HOLD_MS = 30 * 60 * 1000;

/** The most that a start is spread after its tick. */
const MAX_JITTER_MS = 20_000;

/** How many heavy passes - the ones that reach into containers and other
 *  machines - may be in flight at once, across every job. */
const HEAVY_CONCURRENCY = Math.max(1, Number(process.env.POLARIS_CRON_HEAVY_CONCURRENCY) || 3);

let started = false;

/** When each job last finished, less the spread its start waited, so a long one
 *  does not immediately go again and a spread one keeps its cadence. */
const lastRunAt = new Map<string, number>();

/** A pass in flight in this process. */
interface Flight {
    readonly startedAt: number;
    readonly controller: AbortController;
    step: string;
}

/**
 * Jobs waiting for their start (the spread, or a heavy slot), and passes running
 * now. The lease covers the other processes; these cover this one. A job in
 * either is not started again - never two copies of the same pass, the policy
 * Kubernetes calls `concurrencyPolicy: Forbid`.
 */
const queued = new Set<string>();
const live = new Map<string, Flight>();

/**
 * Passes aborted for overrunning that have not ended yet, and when each was.
 *
 * A pass reaches containers and remote hosts, and a wedged connection can leave a
 * promise pending for the life of the process. The abort reaches every exec and
 * daemon call the pass makes, so the real ones end; this is the backstop for one
 * that does not. Before it, a pass stuck for thirty minutes simply had another
 * copy started beside it, which got stuck the same way, every thirty minutes.
 */
const abandoned = new Map<string, number>();

/** At most `max` holders at once; the rest wait their turn in order. */
export function slots(max: number): { acquire(): Promise<() => void>; busy(): number; } {
    let busy = 0;
    const waiting: (() => void)[] = [];
    const handOn = (): void => {
        const next = waiting.shift();
        if (next) next();
        else busy -= 1;
    };
    const grant = (resolve: (release: () => void) => void): void => {
        let done = false;
        resolve(() => {
            if (done) return;
            done = true;
            handOn();
        });
    };
    return {
        acquire: () =>
            new Promise<() => void>((resolve) => {
                if (busy < max) {
                    busy += 1;
                    grant(resolve);
                } else waiting.push(() => grant(resolve));
            }),
        busy: () => busy
    };
}

const heavySlots = slots(HEAVY_CONCURRENCY);

/**
 * How far after its tick a job's start may be spread.
 *
 * Every job due on a tick used to start on the same instant - seven passes over
 * the same game servers at once - so their execs reached the host together. Each
 * start now waits a random part of this (systemd's `RandomizedDelaySec`), small
 * beside the cadence, so a job still runs when it asked to.
 */
export function jitterSpreadMs(everyMs: number, tickMs: number): number {
    return Math.max(0, Math.floor(Math.min(MAX_JITTER_MS, tickMs / 2, everyMs / 4)));
}

/** How long one pass of `job` may run before it is aborted. */
export function passTimeoutMs(job: Pick<ScheduledJob, "timeoutMs" | "leaseMs">): number {
    return Math.min(job.timeoutMs ?? job.leaseMs ?? DEFAULT_TIMEOUT_MS, MAX_TIMEOUT_MS);
}

/**
 * Whether a job last finished at `last` is due on a tick at `now`.
 *
 * Half a tick of slack, because the clock is stamped when a pass finishes, which
 * is always a little after the tick that started it: held to the full cadence, a
 * job due every tick was only ever due on every other one, and a minute-grained
 * schedule quietly ran every two.
 */
export function due(
    everyMs: number,
    last: number | undefined,
    now: number,
    tickMs: number
): boolean {
    return last === undefined || now - last >= everyMs - tickMs / 2;
}

/**
 * Run one job now, whatever the clock says, and report what it did. Null means it
 * did not run because somebody else is already running it - this process, or
 * another one holding its lease.
 *
 * This is what the cron routes call, so an external trigger and the internal tick
 * cannot both be inside the same job: an operator who wired their own scheduler
 * against the old advice keeps it, and it stops doubling up rather than starting
 * to.
 */
export async function runScheduledJob(key: string): Promise<unknown> {
    const job = scheduledJobs().find((entry) => entry.key === key);
    if (!job) throw new Error(`No scheduled job called ${key}`);
    return run(job, 0);
}

function took(ms: number): string {
    const total = Math.round(ms / 1000);
    return total >= 60 ? `${Math.floor(total / 60)}m ${total % 60}s` : `${total}s`;
}

/** Whether `job` may be started now: not waiting, not running, and not held by
 *  an aborted pass of it that is still winding down. */
function free(job: ScheduledJob, now: number): boolean {
    if (queued.has(job.key) || live.has(job.key)) return false;
    const since = abandoned.get(job.key);
    if (since === undefined) return true;
    if (now - since < ABANDONED_HOLD_MS) return false;
    console.error(
        `polaris: the ${job.key} pass aborted ${took(now - since)} ago never ended; starting the job again beside it`
    );
    abandoned.delete(job.key);
    return true;
}

async function run(job: ScheduledJob, delayMs: number): Promise<unknown> {
    if (!free(job, Date.now())) return null;
    queued.add(job.key);
    let release: (() => void) | null = null;
    try {
        if (delayMs > 0) {
            await new Promise<void>((resolve) => setTimeout(resolve, delayMs).unref?.());
        }
        // The heavy slot is waited for before the clock starts: a pass is timed
        // on what it does, not on how long the others kept it waiting.
        if (job.heavy) release = await heavySlots.acquire();
    } finally {
        queued.delete(job.key);
    }
    return fly(job, delayMs, release);
}

async function fly(job: ScheduledJob, delayMs: number, release: (() => void) | null): Promise<unknown> {
    const flight: Flight = { startedAt: Date.now(), controller: new AbortController(), step: "starting" };
    live.set(job.key, flight);
    const { signal } = flight.controller;
    const context: JobContext = {
        signal,
        step: (label) => {
            flight.step = label;
        }
    };
    const limitMs = passTimeoutMs(job);
    const body = runInPass(context, () => runJobBody(job));
    const aborted = new Promise<never>((_, reject) => {
        signal.addEventListener("abort", () => reject(signal.reason), { once: true });
    });
    // The race below is what hands the abort back; it must not also count as an
    // unhandled rejection when the body wins.
    aborted.catch(() => undefined);
    const timer = setTimeout(() => {
        const reason = new Error(`the ${job.key} pass ran past ${took(limitMs)}`);
        reason.name = "TimeoutError";
        // Recorded before the abort, whose listeners run synchronously.
        abandoned.set(job.key, Date.now());
        console.error(
            `polaris: the ${job.key} pass was aborted after ${took(Date.now() - flight.startedAt)}, while ${flight.step}`
        );
        flight.controller.abort(reason);
    }, limitMs);
    timer.unref?.();
    try {
        return await Promise.race([body, aborted]);
    } finally {
        clearTimeout(timer);
        release?.();
        // Stamped on the way out rather than on the way in: a job that takes
        // longer than its own cadence would otherwise be due again the instant it
        // returned, and would run back to back forever. Less the spread its start
        // waited, which is not time the job spent.
        lastRunAt.set(job.key, Date.now() - delayMs);
        live.delete(job.key);
        if (signal.aborted) {
            // Said when the abandoned pass does end, so the log shows whether the
            // abort reached it, and the job is free to go again.
            void body
                .catch(() => undefined)
                .finally(() => {
                    console.error(
                        `polaris: the aborted ${job.key} pass ended ${took(Date.now() - flight.startedAt)} after it started`
                    );
                    abandoned.delete(job.key);
                });
        }
    }
}
/**
 * Start the schedule. Idempotent, and skipped entirely when
 * `POLARIS_CRON=off` - the escape hatch for an instance where the first pass is
 * doing more than somebody wants it to while they look into it.
 *
 * That switch now covers more than it did. Domain health and Watch alarms used
 * to be timers of their own in `instrumentation.ts` and ran whatever it was set
 * to; they are scheduled jobs here, so turning the schedule off turns the
 * monitoring off with it - no alarm is evaluated and no domain is probed, which
 * is to say nobody is told when one breaks. It is said out loud on the way past
 * for that reason: it is the one consequence of this flag that is invisible
 * afterwards, because what it stops is the thing whose whole job is to speak up.
 */
export function startScheduledWork(): void {
    if (started) return;
    if (process.env.POLARIS_CRON === "off") {
        console.warn(
            "polaris: POLARIS_CRON=off - no scheduled work is running, which includes Watch alarms and domain health, so nothing will report an outage"
        );
        return;
    }
    started = true;

    const ticker = (jobs: () => readonly ScheduledJob[], tickMs: number) => (): void => {
        const now = Date.now();
        for (const job of jobs()) {
            if (!due(job.everyMs, lastRunAt.get(job.key), now, tickMs)) continue;
            const delay = Math.floor(Math.random() * jitterSpreadMs(job.everyMs, tickMs));
            void run(job, delay).catch((error: unknown) => {
                // An overrun has already said so, with the step it was on.
                if (error instanceof Error && error.name === "TimeoutError") return;
                console.error(`polaris: the ${job.key} pass failed:`, error);
            });
        }
    };

    // The list is read on every tick: an installed app's jobs arrive with its code.
    const tick = ticker(() => scheduledJobs().filter((job) => job.everyMs >= TICK_MS), TICK_MS);
    setTimeout(tick, FIRST_PASS_MS).unref?.();
    setInterval(tick, TICK_MS).unref?.();

    // The jobs that ask for less than a tick - Polaris' own and an installed
    // app's, read on every quick tick for the same reason as above: an app's
    // arrive with its code, after this has started. The quick interval is the
    // shortest of Polaris' own, and never longer than `APP_QUICK_MS`, so an
    // app's job (Calendar ringing alarms and timers) is never waited on for
    // more than that.
    const own = SCHEDULED_JOBS.filter((job) => job.everyMs < TICK_MS).map((job) => job.everyMs);
    const quickMs = Math.max(QUICK_TICK_FLOOR_MS, Math.min(APP_QUICK_MS, ...own));
    const quickTick = ticker(() => scheduledJobs().filter((job) => job.everyMs < TICK_MS), quickMs);
    setTimeout(() => {
        quickTick();
        setInterval(quickTick, quickMs).unref?.();
    }, FIRST_PASS_MS).unref?.();
}
