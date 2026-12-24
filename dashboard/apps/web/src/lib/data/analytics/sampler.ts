/**
 * The timer that fills the Activity history.
 *
 * Reads only databases somebody has opened Activity on in the last two weeks
 * (`store.due`), once a minute each, a few at a time. Nothing here dials a
 * database nobody looks at: the comment that used to head the stats panel was
 * right that a sampler over every saved connection would be the load it
 * measures, and a watched set is how it stays small.
 *
 * Every reading re-resolves the address with the watching account's own access,
 * so a connection that was deleted, a server that was unregistered or an account
 * that lost the permission stops being read and drops out after a few failures.
 * One database that will not answer never delays the rest: readings run a few at
 * a time and each is bounded by the driver's own connect and statement limits.
 *
 * Server-only. Started from instrumentation, after the predecessor has stopped, so
 * an update's overlap never doubles the readings.
 */

import * as store from "./store";
import { sampleNow, type Target } from "./service";
import { addressOf, managedAddress } from "../connections";

const TICK_MS = 60_000;
/** Maintenance (rollup, pruning) every this many ticks. */
const MAINTENANCE_EVERY = 10;
const CONCURRENCY = 4;
/** After this many readings in a row fail, retry only every `BACKOFF_MS`. */
const FAILURES_BEFORE_BACKOFF = 5;
const BACKOFF_MS = 15 * 60_000;
/** After this many, stop until somebody opens the screen again. */
const FAILURES_BEFORE_GIVING_UP = 200;

type Watch = Awaited<ReturnType<typeof store.due>>[number];

/** Whether a watch is read this tick, given how it has been going. Pure. */
export function readThisTick(
    watch: { failures: number; lastSampledAt: Date | null },
    now: number
): boolean {
    if (watch.failures >= FAILURES_BEFORE_GIVING_UP) return false;
    if (watch.failures < FAILURES_BEFORE_BACKOFF) return true;
    return !watch.lastSampledAt || now - watch.lastSampledAt.getTime() >= BACKOFF_MS;
}

async function targetOf(watch: Watch): Promise<Target> {
    const id = watch.subject.slice(2);
    const address =
        watch.kind === "managed"
            ? await managedAddress(watch.ownerId, id, true)
            : await addressOf(watch.userId, id, false);
    return {
        subject: watch.subject,
        kind: watch.kind === "managed" ? "managed" : "connection",
        userId: watch.userId,
        ownerId: watch.ownerId,
        address,
        managedId: watch.kind === "managed" ? id : null
    };
}

async function readOne(watch: Watch): Promise<void> {
    let target: Target;
    try {
        target = await targetOf(watch);
    } catch {
        await store.recordFailure(watch.subject);
        return;
    }
    await sampleNow(target);
}

/** One tick: read what is due, a few at a time. */
export async function tick(now = Date.now()): Promise<number> {
    const watches = (await store.due(now)).filter((watch) => readThisTick(watch, now));
    let next = 0;
    const worker = async () => {
        while (next < watches.length) {
            const watch = watches[next++] as Watch;
            await readOne(watch).catch(() => undefined);
        }
    };
    await Promise.all(Array.from({ length: Math.min(CONCURRENCY, watches.length) }, worker));
    return watches.length;
}

async function maintain(now = Date.now()): Promise<void> {
    const watches = await store.due(now, 1000);
    for (const watch of watches) await store.rollup(watch.subject, now).catch(() => undefined);
    await store.prune(now);
}

const KEY = Symbol.for("polaris.databases.activity-sampler");

export function startDatabaseSampler(): void {
    const holder = globalThis as { [KEY]?: NodeJS.Timeout };
    if (holder[KEY]) return;
    let ticks = 0;
    let running = false;
    const timer = setInterval(() => {
        if (running) return;
        running = true;
        ticks += 1;
        void tick()
            .then(() => (ticks % MAINTENANCE_EVERY === 0 ? maintain() : undefined))
            .catch((error) => console.error("databases: activity sampler tick failed", error))
            .finally(() => {
                running = false;
            });
    }, TICK_MS);
    timer.unref();
    holder[KEY] = timer;
}
