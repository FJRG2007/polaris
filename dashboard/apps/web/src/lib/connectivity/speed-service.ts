/**
 * The line's speed over time: a scheduled test now and then against Cloudflare's
 * public speed test (never one of the owner's own servers), stored so the screen
 * can draw it and the normal can be learned from it, and a notification when the
 * line stays well below that normal.
 *
 * Every decision - when to test, how much one may spend, what counts as slow -
 * is made by the pure code in `speed-tests.ts`; this module reads what it needs,
 * runs the measurement, stores it, and says what changed. An outage is not its
 * business: the line sampler already announces that, and no test runs while the
 * line is down.
 *
 * Server-only.
 */

import { prisma } from "@polaris/db";
import * as speed from "./speed-tests";
import { lineState } from "./line-sampler";
import { translatorFor } from "@/lib/i18n/translate";
import { rateLimit } from "@/lib/rate-limit-service";
import { LOCAL_HOST_SUBJECT } from "@/lib/metrics-shared";
import type { NamespaceTranslator } from "@/lib/i18n/types";
import { getSetting, setSetting } from "@/lib/setting-store";
import { DEFAULT_LOCALE, type Permission } from "@polaris/core";
import { notifyOperators } from "@/lib/notifications/operators";
import {
    measureSpeed,
    SPEED_TEST_LIMIT,
    SPEED_TEST_WINDOW_MS,
    type Measurement
} from "@/lib/diagnostics/speed-test";

const PERMISSION: Permission = "system.manage";
const HREF = "/router/connectivity";
const DAY_MS = 24 * 60 * 60 * 1000;

/** The only host a test talks to. */
export const SPEED_TARGET = "speed.cloudflare.com";

/** The notification catalog entry of each kind of event. */
export const SPEED_NOTICES = {
    slow: "network.speedSlow",
    back: "network.speedBack"
} as const;

/** What the screen draws: one test, with its time as epoch milliseconds. */
export interface SpeedRow extends speed.SpeedResult {
    manual: boolean;
    bytes: number;
}

const ROW_SELECT = {
    at: true,
    ok: true,
    manual: true,
    downMbps: true,
    upMbps: true,
    idleLatencyMs: true,
    loadedLatencyMs: true,
    bytes: true
} as const;

type StoredRow = {
    at: Date;
    ok: boolean;
    manual: boolean;
    downMbps: number | null;
    upMbps: number | null;
    idleLatencyMs: number | null;
    loadedLatencyMs: number | null;
    bytes: bigint;
};

function rowOf(row: StoredRow): SpeedRow {
    return {
        at: row.at.getTime(),
        ok: row.ok,
        manual: row.manual,
        downMbps: row.downMbps,
        upMbps: row.upMbps,
        idleLatencyMs: row.idleLatencyMs,
        loadedLatencyMs: row.loadedLatencyMs,
        bytes: Number(row.bytes)
    };
}

async function recentRows(take: number): Promise<SpeedRow[]> {
    const rows = await prisma.connectivitySpeedTest.findMany({
        orderBy: { at: "desc" },
        take,
        select: ROW_SELECT
    });
    return rows.map(rowOf);
}

async function monthBytes(now: number): Promise<number> {
    const sum = await prisma.connectivitySpeedTest.aggregate({
        where: { at: { gte: new Date(speed.monthStart(now)) } },
        _sum: { bytes: true }
    });
    return Number(sum._sum.bytes ?? 0);
}

/** The host's traffic right now, from the two latest metric readings. */
async function hostTraffic(now: number): Promise<{ rxMbps: number; txMbps: number } | null> {
    const rows = await prisma.metricSample.findMany({
        where: { subjectType: "host", subjectId: LOCAL_HOST_SUBJECT },
        orderBy: { ts: "desc" },
        take: 2,
        select: { ts: true, netRxBytes: true, netTxBytes: true }
    });
    return speed.trafficOf(
        rows.map((row) => ({
            at: row.ts.getTime(),
            rxBytes: row.netRxBytes === null ? null : Number(row.netRxBytes),
            txBytes: row.netTxBytes === null ? null : Number(row.netTxBytes)
        })),
        now
    );
}

async function loadSettings(): Promise<speed.SpeedSettings> {
    return speed.parseSpeedSettings(await getSetting(speed.SPEED_SETTINGS_KEY));
}

async function loadState(): Promise<speed.SpeedState> {
    return speed.parseSpeedState(await getSetting(speed.SPEED_STATE_KEY));
}

async function saveState(state: speed.SpeedState): Promise<void> {
    await setSetting(speed.SPEED_STATE_KEY, JSON.stringify(state));
}

/** The measurement a scheduled or manual test runs, bounded by the line's normal. */
async function measure(baseline: speed.SpeedBaseline, caps: speed.SpeedCaps): Promise<Measurement | null> {
    return measureSpeed({
        downBytes: caps.downBytes,
        upBytes: caps.upBytes,
        legTimeoutMs: caps.directionMs,
        downChunks: speed.SPEED_DOWN_CHUNKS,
        upChunks: speed.SPEED_UP_CHUNKS,
        streams: speed.streamsFor(baseline),
        settle: { stop: (samples) => speed.shouldStop(samples), minMs: speed.MIN_SAMPLE_MS },
        loaded: true
    });
}

type Words = (t: NamespaceTranslator<"notices">) => { title: string; body: string };

function format(signal: speed.SpeedSignal, value: number): string {
    return signal === "down" || signal === "up" ? `${value.toFixed(1)} Mbps` : `${Math.round(value)} ms`;
}

function wordsOf(event: speed.SpeedEvent): Words {
    const values = { value: format(event.signal, event.value), normal: format(event.signal, event.normal) };
    return (t) => ({
        title: t(`connectivity.speed.${event.kind}.${event.signal}Title`),
        body: t(`connectivity.speed.${event.kind}.${event.signal}Body`, values)
    });
}

async function announce(event: speed.SpeedEvent): Promise<void> {
    const say = wordsOf(event);
    const fallback = say(translatorFor(DEFAULT_LOCALE, "notices"));
    await notifyOperators({
        permission: PERMISSION,
        event: SPEED_NOTICES[event.kind],
        title: fallback.title,
        body: fallback.body,
        say,
        href: HREF,
        level: event.kind === "back" ? "success" : "warning",
        actionRequired: false,
        metadata: { speed: event }
    }).catch((error: unknown) => console.error("polaris: a speed notification failed:", error));
}

/** Run one test, store it, and move the alerts. Returns the stored row. */
async function runAndRecord(
    now: number,
    manual: boolean,
    settings: speed.SpeedSettings,
    state: speed.SpeedState,
    baseline: speed.SpeedBaseline,
    caps: speed.SpeedCaps
): Promise<{ row: SpeedRow; state: speed.SpeedState } | null> {
    let measured: Measurement | null;
    let error: string | null = null;
    try {
        measured = await measure(baseline, caps);
        // Another test holds the line: nothing was measured, so nothing is stored.
        if (measured === null) return null;
    } catch (cause) {
        console.error("polaris: a speed test failed:", cause);
        measured = null;
        error = "failed";
    }
    const ok = measured !== null && (measured.downloadMbps !== null || measured.uploadMbps !== null);
    const stored = await prisma.connectivitySpeedTest.create({
        data: {
            at: new Date(now),
            ok,
            manual,
            downMbps: measured?.downloadMbps ?? null,
            upMbps: measured?.uploadMbps ?? null,
            idleLatencyMs: measured?.latencyMs ?? null,
            loadedLatencyMs: measured?.loadedLatencyMs ?? null,
            bytes: BigInt(Math.max(0, Math.round(measured?.bytes ?? 0))),
            target: SPEED_TARGET,
            error: ok ? null : (error ?? "unreachable")
        },
        select: ROW_SELECT
    });
    const row = rowOf(stored);
    const { signals, events } = speed.advanceAlerts(state.signals, row, baseline, settings);
    for (const event of events) await announce(event);
    return { row, state: { ...state, signals } };
}

async function prune(now: number): Promise<void> {
    await prisma.connectivitySpeedTest.deleteMany({
        where: { at: { lt: new Date(now - speed.SPEED_RETENTION_DAYS * DAY_MS) } }
    });
}

/** What a scheduled pass looks at before it decides. */
async function context(now: number) {
    const [settings, state, rows, spent] = await Promise.all([
        loadSettings(),
        loadState(),
        recentRows(speed.BASELINE_TESTS * 2),
        monthBytes(now)
    ]);
    const baseline = speed.baselineOf(rows, now);
    const caps = speed.capsFor(baseline.tests > 0 ? baseline : null, settings);
    return { settings, state, rows, spent, baseline, caps };
}

/**
 * The cron pass: test when one is due and the line can take it. A pass that is
 * not due changes nothing; one that is due but skipped (line down, busy, budget,
 * too soon) tries again on the next pass, so a busy evening delays the test
 * instead of dropping it.
 */
export async function runScheduledSpeedTest(now = Date.now()): Promise<void> {
    const { settings, state, rows, spent, baseline, caps } = await context(now);
    if (!settings.enabled || (state.nextAt !== null && now < state.nextAt)) return;
    const [line, traffic] = await Promise.all([lineState(), hostTraffic(now)]);
    const decision = speed.scheduleDecision({
        now,
        settings,
        state,
        lineUp: line.status === "up",
        lastTestAt: rows[0]?.at ?? null,
        monthBytes: spent,
        expected: speed.expectedBytes(caps),
        traffic,
        baseline: baseline.tests > 0 ? baseline : null
    });
    if (!decision.run) {
        // The budget will not refill before the month turns: wait for the next slot.
        if (decision.reason === "budget") await saveState({ ...state, nextAt: speed.nextRunAt(now, settings) });
        return;
    }
    const outcome = await runAndRecord(now, false, settings, state, baseline, caps);
    if (!outcome) return;
    await saveState({ ...outcome.state, nextAt: speed.nextRunAt(now, settings) });
    await prune(now);
}

export type SpeedNowOutcome =
    | { ok: true; row: SpeedRow }
    | { ok: false; reason: "busy" | "limited" | "budget" | "lineDown"; retryAfterMs: number };

/**
 * The Test now button: the same bounded measurement, counted in the month's
 * budget and limited together with the diagnostics test, since both spend the
 * same line.
 */
export async function runSpeedTestNow(now = Date.now()): Promise<SpeedNowOutcome> {
    const { settings, state, spent, baseline, caps } = await context(now);
    const line = await lineState();
    if (line.status !== "up") return { ok: false, reason: "lineDown", retryAfterMs: 0 };
    if (spent + speed.expectedBytes(caps) > speed.budgetBytes(settings)) {
        return { ok: false, reason: "budget", retryAfterMs: 0 };
    }
    const allowed = await rateLimit("diagnostics:speed-test", SPEED_TEST_LIMIT, SPEED_TEST_WINDOW_MS);
    if (!allowed.ok) return { ok: false, reason: "limited", retryAfterMs: allowed.retryAfterMs };
    const outcome = await runAndRecord(now, true, settings, state, baseline, caps);
    if (!outcome) return { ok: false, reason: "busy", retryAfterMs: caps.directionMs * 2 };
    // A manual test moves the alerts but leaves the schedule alone.
    const latest = await loadState();
    await saveState({ ...outcome.state, nextAt: latest.nextAt });
    return { ok: true, row: outcome.row };
}

/** How many tests the history shows: about a month at the default pace. */
const HISTORY_TESTS = 120;

export interface SpeedReport {
    settings: speed.SpeedSettings;
    latest: SpeedRow | null;
    baseline: speed.SpeedBaseline;
    history: SpeedRow[];
    monthBytes: number;
    nextAt: number | null;
    degraded: speed.SpeedSignal[];
}

/** What the connectivity screen shows. */
export async function speedReport(now = Date.now()): Promise<SpeedReport> {
    const [settings, state, history, spent] = await Promise.all([
        loadSettings(),
        loadState(),
        recentRows(HISTORY_TESTS),
        monthBytes(now)
    ]);
    return {
        settings,
        latest: history[0] ?? null,
        baseline: speed.baselineOf(history, now + 1),
        history: history.reverse(),
        monthBytes: spent,
        nextAt: settings.enabled ? state.nextAt : null,
        degraded: speed.SPEED_SIGNALS.filter((signal) => state.signals[signal].degraded)
    };
}
