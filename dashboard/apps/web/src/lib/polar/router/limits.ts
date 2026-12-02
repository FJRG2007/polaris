/**
 * A key's own allowance, as the router holds it to.
 *
 * Requests a minute, tokens a minute and calls at once are counted in this
 * process: a sliding one-minute log of calls and of the tokens they spent
 * (`noteKeyTokens`, called as each answer is recorded) and a counter of calls
 * in flight, the same pair
 * free-claude-code keeps per provider (`providers/admission_capacity.py`),
 * here per key because a free tier is a per-key allowance. A dashboard that
 * runs as more than one process would count each separately; one Polaris runs
 * one web process.
 *
 * Requests and tokens a day and a month are read from what was recorded
 * (`PolarUsage.keyId`), so they hold across restarts and include every surface
 * that spends a key - chat, helpers, voice, the compatible API. Those reads
 * are grouped (three queries whatever the number of keys) and kept for a few
 * seconds per key, so a burst of calls does not run an aggregate each; a key
 * can overshoot its day or month cap by what it spends in that window, which
 * the cap's own granularity (a day, a month) dwarfs.
 *
 * Every map here is bounded: entries with nothing left in their minute are
 * dropped as they are read, and past `TRACKED_KEYS_MOST` the oldest key is
 * forgotten (it is then counted afresh), so a deployment with a million keys
 * holds what is busy, not what exists.
 *
 * Server-only.
 */

import { prisma } from "@polaris/db";
import { hasKeyLimits, type KeyLimits, type KeyState } from "@/lib/agents/key-limits";

const MINUTE = 60_000;

/** Most keys whose minute is tracked at once, per map. */
export const TRACKED_KEYS_MOST = 20_000;

/** The calls started in the last minute, the tokens spent in it, and the
 *  calls in flight, per key. */
const started = new Map<string, number[]>();
const tokenLog = new Map<string, Array<{ at: number; tokens: number }>>();
const inFlight = new Map<string, number>();

/** Set a key's entry, forgetting the oldest key once the map is full. A Map
 *  iterates in insertion order, so re-inserting moves a key to the back. */
function remember<V>(map: Map<string, V>, key: string, value: V): void {
    map.delete(key);
    map.set(key, value);
    while (map.size > TRACKED_KEYS_MOST) {
        const oldest = map.keys().next().value;
        if (oldest === undefined) break;
        map.delete(oldest);
    }
}

/** What admitting a call answers: a release to call when it ends, or how long
 *  until a slot opens. */
export type Admission = { ok: true; release: () => void } | { ok: false; retryInMs: number };

const NOOP = () => undefined;

/** The tokens a key spent in the minute before `now`, with the entries that
 *  left the minute dropped. Pure on its input. */
export function minuteTokens(
    log: ReadonlyArray<{ at: number; tokens: number }>,
    now: number
): { tokens: number; kept: Array<{ at: number; tokens: number }> } {
    const kept = log.filter((entry) => now - entry.at < MINUTE);
    return { tokens: kept.reduce((sum, entry) => sum + entry.tokens, 0), kept };
}

/**
 * Record what one answer on a key spent, for its tokens-a-minute limit. Called
 * by the usage recorder for every answer a stored key paid for; a key nobody
 * limited by the minute is still logged, since its limit can be set at any
 * moment and the minute before counts.
 */
export function noteKeyTokens(keyId: string | null | undefined, tokens: number, now = Date.now()): void {
    if (!keyId || !(tokens > 0)) return;
    const { kept } = minuteTokens(tokenLog.get(keyId) ?? [], now);
    kept.push({ at: now, tokens: Math.round(tokens) });
    remember(tokenLog, keyId, kept);
}

/**
 * Take a slot for one call on this key, or say when one opens. A key with no
 * minute or concurrency limit is always admitted.
 */
export function admit(
    keyId: string | undefined,
    limits: KeyLimits | undefined,
    now = Date.now()
): Admission {
    if (!keyId || !limits) return { ok: true, release: NOOP };
    const { requestsPerMinute, concurrency } = limits;
    const tokensPerMinute = limits.tokensPerMinute ?? null;
    if (requestsPerMinute === null && concurrency === null && tokensPerMinute === null) {
        return { ok: true, release: NOOP };
    }
    const log = (started.get(keyId) ?? []).filter((at) => now - at < MINUTE);
    if (requestsPerMinute !== null && log.length >= requestsPerMinute) {
        remember(started, keyId, log);
        return { ok: false, retryInMs: Math.max(1, MINUTE - (now - log[0]!)) };
    }
    if (tokensPerMinute !== null) {
        const spent = minuteTokens(tokenLog.get(keyId) ?? [], now);
        if (spent.kept.length === 0) tokenLog.delete(keyId);
        else remember(tokenLog, keyId, spent.kept);
        if (spent.tokens >= tokensPerMinute) {
            return { ok: false, retryInMs: Math.max(1, MINUTE - (now - spent.kept[0]!.at)) };
        }
    }
    const running = inFlight.get(keyId) ?? 0;
    if (concurrency !== null && running >= concurrency) {
        remember(started, keyId, log);
        return { ok: false, retryInMs: 1_000 };
    }
    log.push(now);
    remember(started, keyId, log);
    inFlight.set(keyId, running + 1);
    let released = false;
    return {
        ok: true,
        release: () => {
            if (released) return;
            released = true;
            const left = (inFlight.get(keyId) ?? 1) - 1;
            if (left > 0) inFlight.set(keyId, left);
            else inFlight.delete(keyId);
        }
    };
}

/** Calls in flight, started this minute and tokens spent this minute on a key,
 *  for its screen. */
export function keyPressure(
    keyId: string,
    now = Date.now()
): { inFlight: number; lastMinute: number; tokensLastMinute: number } {
    return {
        inFlight: inFlight.get(keyId) ?? 0,
        lastMinute: (started.get(keyId) ?? []).filter((at) => now - at < MINUTE).length,
        tokensLastMinute: minuteTokens(tokenLog.get(keyId) ?? [], now).tokens
    };
}

/** How many keys each in-process map holds. For tests and the bound. */
export function trackedKeys(): { started: number; tokens: number; inFlight: number; spend: number } {
    return { started: started.size, tokens: tokenLog.size, inFlight: inFlight.size, spend: spendCache.size };
}

/** Forget every count. For tests. */
export function resetKeyAdmission(): void {
    started.clear();
    tokenLog.clear();
    inFlight.clear();
    spendCache.clear();
}

/** The first moment of the current UTC day. */
export function dayStart(now = new Date()): Date {
    return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
}

/** The first moment of the current UTC calendar month. */
export function monthStartUtc(now = new Date()): Date {
    return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
}

/** The first moment of the next UTC day. */
export function nextDayStart(now = new Date()): Date {
    return new Date(dayStart(now).getTime() + 86_400_000);
}

/** The first moment of the next UTC calendar month. */
export function nextMonthStart(now = new Date()): Date {
    return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1));
}

/** What a key spent today and this month. `requestsThisMonth` is absent from
 *  a spend read before it was counted, and reads as zero. */
export interface KeySpend {
    requestsToday: number;
    tokensToday: number;
    tokensThisMonth: number;
    requestsThisMonth?: number;
}

const NOTHING: KeySpend = { requestsToday: 0, tokensToday: 0, tokensThisMonth: 0, requestsThisMonth: 0 };

/** How long a key's read spend is trusted. */
export const SPEND_TTL_MS = 5_000;

/** Spend read lately, per key, with the day it was read on. Bounded like the
 *  minute maps. */
const spendCache = new Map<string, { at: number; day: number; spend: KeySpend }>();

/**
 * What each key spent today and this month, from the recorded answers: three
 * grouped reads on the `[keyId, createdAt]` index, whatever the number of
 * keys, and none at all for keys read in the last few seconds. Keys with no
 * row spent nothing.
 */
export async function keySpend(keyIds: readonly string[], now = new Date()): Promise<Map<string, KeySpend>> {
    const found = new Map<string, KeySpend>();
    if (keyIds.length === 0) return found;
    const day = dayStart(now).getTime();
    const at = now.getTime();
    const ids: string[] = [];
    for (const id of new Set(keyIds)) {
        const known = spendCache.get(id);
        if (known && known.day === day && at - known.at >= 0 && at - known.at < SPEND_TTL_MS) {
            found.set(id, known.spend);
        } else ids.push(id);
    }
    if (ids.length === 0) return found;
    const [today, month, monthCalls] = await Promise.all([
        prisma.polarUsage.groupBy({
            by: ["keyId"],
            where: { keyId: { in: ids }, createdAt: { gte: dayStart(now) } },
            _count: { _all: true },
            _sum: { inputTokens: true, outputTokens: true }
        }),
        prisma.polarUsage.groupBy({
            by: ["keyId"],
            where: { keyId: { in: ids }, createdAt: { gte: monthStartUtc(now) } },
            _sum: { inputTokens: true, outputTokens: true }
        }),
        prisma.polarUsage.groupBy({
            by: ["keyId"],
            where: { keyId: { in: ids }, createdAt: { gte: monthStartUtc(now) } },
            _count: { _all: true }
        })
    ]);
    const read = new Map<string, KeySpend>();
    for (const row of today) {
        if (!row.keyId) continue;
        read.set(row.keyId, {
            ...NOTHING,
            requestsToday: row._count._all,
            tokensToday: (row._sum?.inputTokens ?? 0) + (row._sum?.outputTokens ?? 0)
        });
    }
    for (const row of month) {
        if (!row.keyId) continue;
        read.set(row.keyId, {
            ...(read.get(row.keyId) ?? NOTHING),
            tokensThisMonth: (row._sum?.inputTokens ?? 0) + (row._sum?.outputTokens ?? 0)
        });
    }
    for (const row of monthCalls) {
        if (!row.keyId || !ids.includes(row.keyId)) continue;
        read.set(row.keyId, { ...(read.get(row.keyId) ?? NOTHING), requestsThisMonth: row._count?._all ?? 0 });
    }
    for (const id of ids) {
        const spend = read.get(id) ?? NOTHING;
        remember(spendCache, id, { at, day, spend });
        if (read.has(id)) found.set(id, spend);
    }
    return found;
}

/** Whether a key has spent its own day or month allowance. Pure. */
export function allowanceState(limits: KeyLimits, spend: KeySpend | undefined): KeyState {
    const spent = spend ?? NOTHING;
    if (limits.tokensPerMonth !== null && spent.tokensThisMonth >= limits.tokensPerMonth) {
        return "limit_month";
    }
    const monthCap = limits.requestsPerMonth ?? null;
    if (monthCap !== null && (spent.requestsThisMonth ?? 0) >= monthCap) return "limit_month";
    if (limits.requestsPerDay !== null && spent.requestsToday >= limits.requestsPerDay) return "limit_day";
    if (limits.tokensPerDay !== null && spent.tokensToday >= limits.tokensPerDay) return "limit_day";
    return "ready";
}

/** When a key that has spent its allowance is given one again: the next UTC
 *  day for a day cap, the next month for a month cap. Null for a key that is
 *  not spent. Pure. */
export function allowanceReturnsAt(limits: KeyLimits, spend: KeySpend | undefined, now = new Date()): Date | null {
    const state = allowanceState(limits, spend);
    if (state === "limit_month") return nextMonthStart(now);
    if (state === "limit_day") return nextDayStart(now);
    return null;
}

/**
 * Seconds until the first of these spent keys has an allowance again, for a
 * Retry-After: the earliest reset among them, at least one second. Null when
 * none of them is spent. Pure.
 */
export function quotaRetryAfterSeconds(
    keys: ReadonlyArray<{ limits: KeyLimits; spend: KeySpend | undefined }>,
    now = new Date()
): number | null {
    let soonest: number | null = null;
    for (const key of keys) {
        const at = allowanceReturnsAt(key.limits, key.spend, now);
        if (at && (soonest === null || at.getTime() < soonest)) soonest = at.getTime();
    }
    if (soonest === null) return null;
    return Math.max(1, Math.ceil((soonest - now.getTime()) / 1000));
}

/** Whether these limits set a day or month cap, the ones read from usage. */
export function hasPeriodLimits(limits: KeyLimits): boolean {
    return hasKeyLimits({ ...limits, requestsPerMinute: null, concurrency: null, tokensPerMinute: null });
}

/**
 * The keys among these that have spent their day or month allowance. Reads
 * the recorded usage only for keys that set one of those limits.
 */
export async function spentKeys(
    keys: ReadonlyArray<{ keyId?: string; limits?: KeyLimits }>
): Promise<Set<string>> {
    const limited = keys.filter(
        (key): key is { keyId: string; limits: KeyLimits } =>
            !!key.keyId && !!key.limits && hasPeriodLimits(key.limits)
    );
    if (limited.length === 0) return new Set();
    const spend = await keySpend(limited.map((key) => key.keyId)).catch(() => new Map<string, KeySpend>());
    return new Set(
        limited
            .filter((key) => allowanceState(key.limits, spend.get(key.keyId)) !== "ready")
            .map((key) => key.keyId)
    );
}
