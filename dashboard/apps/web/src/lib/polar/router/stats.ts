/**
 * What the router has seen of each model on each provider, deployment-wide:
 * how often it answered, how often it failed in a way that is the model's,
 * and how fast. The bandit in `scoring.ts` ranks by it.
 *
 * Kept off the turn's path: a step's outcome is an increment on a bounded map
 * in memory; the map is flushed to `PolarRouteStat` (one row per model and
 * hour, upserted with increments) at most every half minute by a timer that
 * does not hold the process open. A restart loses at most that half minute.
 * On first use the last week of hours is read back - one grouped, bounded
 * query - so a restart does not forget which models work.
 *
 * Server-only.
 */

import { prisma } from "@polaris/db";
import type { FailureKind } from "@/lib/polar/provider-failure";
import { NO_STATS, type ModelStats } from "@/lib/polar/router/scoring";

/** Failures that are the model's or its provider's, not the key's. */
const MODEL_FAILURES: ReadonlySet<FailureKind> = new Set(["rate", "busy", "down", "other"]);

/** Whether a failure kind counts against a model's reliability. Pure. */
export function countsAgainstModel(kind: FailureKind): boolean {
    return MODEL_FAILURES.has(kind);
}

/** Most models held in memory; the least recently used goes first. */
export const STATS_MOST = 4_000;
/** Timings kept per model for its median. */
const SAMPLES_MOST = 64;
/** How long rows are kept, and how far back a restart reads. */
const KEEP_MS = 8 * 86_400_000;
const READ_BACK_MS = 7 * 86_400_000;
/** Most models read back after a restart. */
const READ_BACK_MOST = STATS_MOST;
/** Longest wait before what was seen is written. */
const FLUSH_MS = 30_000;
/** Most rows one flush writes; the rest wait for the next. */
const FLUSH_MOST = 500;
const HOUR = 3_600_000;
const PRUNE_EVERY_MS = HOUR;
/** Longest provider and model ids stored. */
const PROVIDER_MOST = 64;
const MODEL_MOST = 200;

interface Pending {
    hour: number;
    successes: number;
    failures: number;
    latencySum: number;
    latencyCount: number;
    ttftSum: number;
    ttftCount: number;
}

interface Entry {
    successes: number;
    failures: number;
    latency: number[];
    ttft: number[];
    /** Means read back from the table, used until samples of this process exist. */
    seededLatency: number | null;
    seededTtft: number | null;
    pending: Pending | null;
}

const entries = new Map<string, Entry>();
/** Counts of an hour that ended before they were written. */
const rolled: Array<{ provider: string; model: string; pending: Pending }> = [];
let hydrated: Promise<void> | null = null;
let timer: ReturnType<typeof setTimeout> | null = null;
let lastPrune = 0;

const keyOf = (provider: string, model: string) => `${provider.slice(0, PROVIDER_MOST)}\u0000${model.slice(0, MODEL_MOST)}`;

function blank(): Entry {
    return { successes: 0, failures: 0, latency: [], ttft: [], seededLatency: null, seededTtft: null, pending: null };
}

/** The entry for a model, made most recent; the least recent leaves at the cap. */
function entryFor(provider: string, model: string): Entry {
    const key = keyOf(provider, model);
    const found = entries.get(key);
    if (found) {
        entries.delete(key);
        entries.set(key, found);
        return found;
    }
    if (entries.size >= STATS_MOST) {
        const oldest = entries.keys().next().value;
        if (oldest !== undefined) entries.delete(oldest);
    }
    const made = blank();
    entries.set(key, made);
    return made;
}

function push(samples: number[], value: number): void {
    samples.push(value);
    if (samples.length > SAMPLES_MOST) samples.shift();
}

/** The median of some samples; null for none. Pure. */
export function median(samples: readonly number[]): number | null {
    if (samples.length === 0) return null;
    const sorted = [...samples].sort((a, b) => a - b);
    const middle = sorted.length >> 1;
    return sorted.length % 2 ? sorted[middle]! : (sorted[middle - 1]! + sorted[middle]!) / 2;
}

/** One step's outcome, as the router reports it. */
export interface StepOutcome {
    provider: string;
    model: string;
    /** "ok" when it answered. */
    kind: FailureKind | "ok";
    latencyMs: number | null;
    ttftMs: number | null;
}

/** Note what one step did. Never throws, never waits. */
export function noteStepStats(outcome: StepOutcome, now = Date.now()): void {
    try {
        const entry = entryFor(outcome.provider, outcome.model);
        const hour = Math.floor(now / HOUR) * HOUR;
        // A new hour starts a new row; the old hour's counts wait for the
        // next flush, which is made due now.
        if (entry.pending && entry.pending.hour !== hour) {
            rolled.push({ provider: outcome.provider.slice(0, PROVIDER_MOST), model: outcome.model.slice(0, MODEL_MOST), pending: entry.pending });
            if (rolled.length > STATS_MOST) rolled.shift();
            entry.pending = null;
            flushSoon(0);
        }
        const pending =
            entry.pending && entry.pending.hour === hour
                ? entry.pending
                : (entry.pending = {
                      hour,
                      successes: 0,
                      failures: 0,
                      latencySum: 0,
                      latencyCount: 0,
                      ttftSum: 0,
                      ttftCount: 0
                  });
        if (outcome.kind === "ok") {
            entry.successes++;
            pending.successes++;
            if (outcome.latencyMs !== null && outcome.latencyMs >= 0) {
                push(entry.latency, outcome.latencyMs);
                pending.latencySum += outcome.latencyMs;
                pending.latencyCount++;
            }
            if (outcome.ttftMs !== null && outcome.ttftMs >= 0) {
                push(entry.ttft, outcome.ttftMs);
                pending.ttftSum += outcome.ttftMs;
                pending.ttftCount++;
            }
        } else if (countsAgainstModel(outcome.kind)) {
            entry.failures++;
            pending.failures++;
        } else {
            return;
        }
        flushSoon(FLUSH_MS);
    } catch (error) {
        console.error("polar: route stats not noted", error instanceof Error ? error.message : error);
    }
}

/** What has been seen of a model. */
export function statsOf(provider: string, model: string): ModelStats {
    const entry = entries.get(keyOf(provider, model));
    if (!entry) return NO_STATS;
    return {
        successes: entry.successes,
        failures: entry.failures,
        latencyMs: median(entry.latency) ?? entry.seededLatency,
        ttftMs: median(entry.ttft) ?? entry.seededTtft
    };
}

/** Read the last week back, once per process; later calls wait on the same
 *  read. A read that fails leaves the memory as it is. */
export function hydrateRouteStats(now = Date.now()): Promise<void> {
    hydrated ??= (async () => {
        try {
            const rows = await prisma.polarRouteStat.groupBy({
                by: ["provider", "model"],
                where: { hour: { gte: new Date(now - READ_BACK_MS) } },
                _sum: {
                    successes: true,
                    failures: true,
                    latencyMsSum: true,
                    latencyCount: true,
                    ttftMsSum: true,
                    ttftCount: true
                },
                orderBy: [{ provider: "asc" }, { model: "asc" }],
                take: READ_BACK_MOST
            });
            for (const row of rows) {
                const entry = entryFor(row.provider, row.model);
                const sum = row._sum;
                entry.successes += sum.successes ?? 0;
                entry.failures += sum.failures ?? 0;
                entry.seededLatency = sum.latencyCount ? (sum.latencyMsSum ?? 0) / sum.latencyCount : null;
                entry.seededTtft = sum.ttftCount ? (sum.ttftMsSum ?? 0) / sum.ttftCount : null;
            }
        } catch (error) {
            console.error("polar: route stats not read back", error instanceof Error ? error.message : error);
        }
    })();
    return hydrated;
}

/** Schedule a flush in `ms`, unless one is due sooner. */
function flushSoon(ms: number): void {
    if (timer && ms > 0) return;
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => {
        timer = null;
        void flushRouteStats();
    }, ms);
    timer.unref?.();
}

/**
 * Write what is pending: one upsert per model and hour, adding to the row.
 * At most `FLUSH_MOST` rows a flush; anything left schedules the next. A write
 * that fails puts its counts back, so nothing is lost but the moment.
 */
export async function flushRouteStats(now = Date.now()): Promise<void> {
    const batch: Array<{ provider: string; model: string; pending: Pending; entry: Entry | null }> = [];
    while (rolled.length > 0 && batch.length < FLUSH_MOST) batch.push({ ...rolled.shift()!, entry: null });
    for (const [key, entry] of entries) {
        if (batch.length >= FLUSH_MOST) break;
        if (!entry.pending) continue;
        const [provider, model] = key.split("\u0000") as [string, string];
        batch.push({ provider, model, pending: entry.pending, entry });
        entry.pending = null;
        if (batch.length >= FLUSH_MOST) break;
    }
    if (batch.length === 0) return;
    try {
        await prisma.$transaction(
            batch.map(({ provider, model, pending }) =>
                prisma.polarRouteStat.upsert({
                    where: { provider_model_hour: { provider, model, hour: new Date(pending.hour) } },
                    create: {
                        provider,
                        model,
                        hour: new Date(pending.hour),
                        successes: pending.successes,
                        failures: pending.failures,
                        latencyMsSum: pending.latencySum,
                        latencyCount: pending.latencyCount,
                        ttftMsSum: pending.ttftSum,
                        ttftCount: pending.ttftCount
                    },
                    update: {
                        successes: { increment: pending.successes },
                        failures: { increment: pending.failures },
                        latencyMsSum: { increment: pending.latencySum },
                        latencyCount: { increment: pending.latencyCount },
                        ttftMsSum: { increment: pending.ttftSum },
                        ttftCount: { increment: pending.ttftCount }
                    }
                })
            )
        );
    } catch (error) {
        console.error("polar: route stats not written", error instanceof Error ? error.message : error);
        // Put the counts back for the next flush, unless newer ones of another
        // hour took their place.
        for (const { provider, model, pending, entry } of batch) {
            if (!entry) {
                if (rolled.length < STATS_MOST) rolled.push({ provider, model, pending });
            } else if (!entry.pending) entry.pending = pending;
            else if (entry.pending.hour === pending.hour) {
                entry.pending.successes += pending.successes;
                entry.pending.failures += pending.failures;
                entry.pending.latencySum += pending.latencySum;
                entry.pending.latencyCount += pending.latencyCount;
                entry.pending.ttftSum += pending.ttftSum;
                entry.pending.ttftCount += pending.ttftCount;
            }
        }
        flushSoon(FLUSH_MS);
        return;
    }
    if (rolled.length > 0 || [...entries.values()].some((entry) => entry.pending)) flushSoon(FLUSH_MS);
    if (now - lastPrune >= PRUNE_EVERY_MS) {
        lastPrune = now;
        await prisma.polarRouteStat
            .deleteMany({ where: { hour: { lt: new Date(now - KEEP_MS) } } })
            .catch((error: unknown) =>
                console.error("polar: old route stats not pruned", error instanceof Error ? error.message : error)
            );
    }
}

/** Forget everything in memory. For tests. */
export function resetRouteStats(): void {
    entries.clear();
    rolled.length = 0;
    hydrated = null;
    lastPrune = 0;
    if (timer) clearTimeout(timer);
    timer = null;
}

/** How many models are held. For tests. */
export function routeStatsSize(): number {
    return entries.size;
}
