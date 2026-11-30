/**
 * Every step a routed call took, kept per person: the steps that were refused
 * and the one that answered, with the key, the kind of refusal and how long it
 * took. `PolarUsage` only holds answers; this is what a success rate is read
 * from.
 *
 * Cheap on the turn's path: a step is pushed onto a bounded buffer in memory
 * and written in batches (`createMany`) - at once when the buffer is full,
 * otherwise within ten seconds by a timer that does not hold the process open.
 * When the database cannot keep up, the oldest rows are dropped rather than
 * memory growing; the count dropped is logged with the next write.
 *
 * Server-only.
 */

import { prisma } from "@polaris/db";
import type { FailureKind } from "@/lib/polar/provider-failure";

/** One step a routed call took. */
export interface RouteOutcome {
    userId: string;
    provider: string;
    model: string;
    keyId: string | null;
    kind: FailureKind | "ok";
    latencyMs: number | null;
    surface: string;
    at?: Date;
}

/** Most rows waiting in memory. */
export const OUTCOME_BUFFER_MOST = 5_000;
/** Rows that make a write due at once. */
const OUTCOME_BATCH = 250;
/** Longest wait before buffered rows are written. */
const OUTCOME_FLUSH_MS = 10_000;
/** How long rows are kept. */
export const OUTCOME_KEEP_MS = 30 * 86_400_000;
const PRUNE_EVERY_MS = 3_600_000;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const buffer: Array<Required<RouteOutcome>> = [];
let dropped = 0;
let timer: ReturnType<typeof setTimeout> | null = null;
let writing: Promise<void> | null = null;
let lastPrune = 0;

/** Note one step. Never throws, never waits. */
export function noteRouteOutcome(outcome: RouteOutcome): void {
    try {
        if (!UUID.test(outcome.userId)) return;
        if (buffer.length >= OUTCOME_BUFFER_MOST) {
            buffer.shift();
            dropped++;
        }
        buffer.push({
            userId: outcome.userId,
            provider: outcome.provider.slice(0, 64),
            model: outcome.model.slice(0, 200),
            keyId: outcome.keyId && UUID.test(outcome.keyId) ? outcome.keyId : null,
            kind: outcome.kind,
            latencyMs:
                outcome.latencyMs === null || !Number.isFinite(outcome.latencyMs)
                    ? null
                    : Math.max(0, Math.min(2_147_483_647, Math.round(outcome.latencyMs))),
            surface: outcome.surface.slice(0, 32),
            at: outcome.at ?? new Date()
        });
        if (buffer.length >= OUTCOME_BATCH) schedule(0);
        else schedule(OUTCOME_FLUSH_MS);
    } catch (error) {
        console.error("polar: route outcome not noted", error instanceof Error ? error.message : error);
    }
}

function schedule(ms: number): void {
    if (timer && ms > 0) return;
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => {
        timer = null;
        void flushRouteOutcomes();
    }, ms);
    timer.unref?.();
}

/** Write what is buffered, one batch at a time; a write already running is
 *  waited for rather than doubled. */
export async function flushRouteOutcomes(now = Date.now()): Promise<void> {
    if (writing) return writing;
    writing = (async () => {
        while (buffer.length > 0) {
            const batch = buffer.splice(0, OUTCOME_BATCH);
            try {
                await prisma.polarRouteOutcome.createMany({
                    data: batch.map((row) => ({
                        userId: row.userId,
                        provider: row.provider,
                        model: row.model,
                        keyId: row.keyId,
                        kind: row.kind,
                        latencyMs: row.latencyMs,
                        surface: row.surface,
                        createdAt: row.at
                    }))
                });
            } catch (error) {
                // A batch the database refused is not retried forever: it is
                // counted as dropped, and what came after still gets its turn.
                dropped += batch.length;
                console.error("polar: route outcomes not written", error instanceof Error ? error.message : error);
                break;
            }
        }
        if (dropped > 0) {
            console.warn(`polar: ${dropped} route outcomes dropped`);
            dropped = 0;
        }
        if (now - lastPrune >= PRUNE_EVERY_MS) {
            lastPrune = now;
            await prisma.polarRouteOutcome
                .deleteMany({ where: { createdAt: { lt: new Date(now - OUTCOME_KEEP_MS) } } })
                .catch((error: unknown) =>
                    console.error("polar: old route outcomes not pruned", error instanceof Error ? error.message : error)
                );
        }
    })().finally(() => {
        writing = null;
    });
    return writing;
}

/** One model's steps over a period. */
export interface ModelOutcomes {
    provider: string;
    model: string;
    attempts: number;
    successes: number;
    failures: number;
    /** Steps per kind of refusal; "ok" is not in it. */
    byKind: Partial<Record<FailureKind, number>>;
    /** successes / attempts, 0..1; null with no attempts. */
    successRate: number | null;
    /** Mean time of the timed steps, ms. */
    avgLatencyMs: number | null;
}

/** Whose steps to read: one person's, or - for an administrator's screen -
 *  the whole deployment's. Always named, never implied. */
export type OutcomeScope = { userId: string } | { deployment: true };

/** Most groups one read returns. */
export const OUTCOMES_READ_MOST = 2_000;

/**
 * The steps of a scope since `since`, per provider and model, most attempted
 * first. One grouped read on the `[userId, createdAt]` (or `[createdAt]`)
 * index, bounded by a date and by `take`. Filter to one provider or model
 * with `provider` / `model`.
 */
export async function routeOutcomes(options: {
    scope: OutcomeScope;
    since: Date;
    until?: Date;
    provider?: string;
    model?: string;
    take?: number;
}): Promise<ModelOutcomes[]> {
    const take = Math.max(1, Math.min(options.take ?? OUTCOMES_READ_MOST, OUTCOMES_READ_MOST));
    const rows = await prisma.polarRouteOutcome.groupBy({
        by: ["provider", "model", "kind"],
        where: {
            ...("userId" in options.scope ? { userId: options.scope.userId } : {}),
            createdAt: { gte: options.since, ...(options.until ? { lt: options.until } : {}) },
            ...(options.provider ? { provider: options.provider } : {}),
            ...(options.model ? { model: options.model } : {})
        },
        _count: { _all: true },
        _avg: { latencyMs: true },
        orderBy: [{ provider: "asc" }, { model: "asc" }, { kind: "asc" }],
        take
    });
    return outcomesByModel(
        rows.map((row) => ({
            provider: row.provider,
            model: row.model,
            kind: row.kind,
            count: row._count._all,
            avgLatencyMs: row._avg.latencyMs
        }))
    );
}

/** Grouped rows folded per model, most attempted first. Pure. */
export function outcomesByModel(
    rows: ReadonlyArray<{ provider: string; model: string; kind: string; count: number; avgLatencyMs: number | null }>
): ModelOutcomes[] {
    const byModel = new Map<string, ModelOutcomes & { latencyWeight: number; latencySum: number }>();
    for (const row of rows) {
        const key = `${row.provider}\u0000${row.model}`;
        const entry =
            byModel.get(key) ??
            {
                provider: row.provider,
                model: row.model,
                attempts: 0,
                successes: 0,
                failures: 0,
                byKind: {},
                successRate: null,
                avgLatencyMs: null,
                latencyWeight: 0,
                latencySum: 0
            };
        entry.attempts += row.count;
        if (row.kind === "ok") entry.successes += row.count;
        else {
            entry.failures += row.count;
            const kind = row.kind as FailureKind;
            entry.byKind[kind] = (entry.byKind[kind] ?? 0) + row.count;
        }
        if (row.avgLatencyMs !== null) {
            entry.latencySum += row.avgLatencyMs * row.count;
            entry.latencyWeight += row.count;
        }
        byModel.set(key, entry);
    }
    return [...byModel.values()]
        .map(({ latencyWeight, latencySum, ...entry }) => ({
            ...entry,
            successRate: entry.attempts > 0 ? entry.successes / entry.attempts : null,
            avgLatencyMs: latencyWeight > 0 ? Math.round(latencySum / latencyWeight) : null
        }))
        .sort((a, b) => b.attempts - a.attempts);
}

/** What is buffered. For tests. */
export function bufferedOutcomes(): ReadonlyArray<Required<RouteOutcome>> {
    return buffer;
}

/** Forget the buffer. For tests. */
export function resetRouteOutcomes(): void {
    buffer.length = 0;
    dropped = 0;
    lastPrune = 0;
    if (timer) clearTimeout(timer);
    timer = null;
}
