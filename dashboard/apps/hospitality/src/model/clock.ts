/**
 * The staff time clock: Spain's registro de jornada (RDL 8/2019) - when each
 * person starts and ends their working day, and their breaks.
 *
 * What is stored is a list of clockings (in, break start, break end, out) that
 * is never changed; a manager's correction is an amendment beside it (move a
 * clocking, void it, or add one that was never made - a forgotten clock-out).
 * Everything here reads the two together:
 *
 * - `effectiveEvents`: the clockings as they count once the amendments apply.
 * - `stateAt`: whether a person is off, working or on a break at an instant,
 *   and so what they may clock next. A working day left open longer than
 *   `MISSING_AFTER_MS` is a forgotten clock-out: it is flagged for a manager
 *   and the person can clock in again the next day.
 * - `workSpans`: the clockings paired into working days with their breaks.
 * - `workerMonth`: a month of one person, day by day, with the weeks that end
 *   in it and their overtime against the weekly hours.
 *
 * Overtime is counted per week (Monday to Sunday), since contracted hours are
 * weekly; a week belongs to the month its Sunday is in, so no week is split
 * between two months or counted twice. Days are the venue's calendar days, by
 * when the working day started: a night shift from 20:00 to 03:00 is the day
 * it began.
 *
 * Pure.
 */

import { addDays, dayStart, localDay, validDay } from "./report-ranges";

export const CLOCK_KINDS = ["in", "breakStart", "breakEnd", "out"] as const;
export type ClockKind = (typeof CLOCK_KINDS)[number];

export type ClockState = "off" | "working" | "onBreak";

/** The weekly hours overtime is counted against when the venue never set any: 40, Spain's ordinary maximum. */
export const DEFAULT_WEEKLY_MINUTES = 40 * 60;

/** A working day still open after this long is a forgotten clock-out (flagged by the next day). */
export const MISSING_AFTER_MS = 16 * 3_600_000;

/** How far back a device's own clock is believed for a clocking it kept while offline. */
export const OFFLINE_TRUST_MS = 72 * 3_600_000;

const MINUTE = 60_000;
const WEEK_MS = 7 * 86_400_000;

export function readClockKind(raw: unknown): ClockKind | null {
    return (CLOCK_KINDS as readonly unknown[]).includes(raw) ? (raw as ClockKind) : null;
}

/** A clocking as stored, its times in milliseconds. */
export interface ClockEventRow {
    readonly id: string;
    readonly staffId: string;
    readonly kind: ClockKind;
    readonly at: number;
    readonly verified?: boolean;
}

export const AMEND_ACTIONS = ["move", "void", "add"] as const;
export type AmendAction = (typeof AMEND_ACTIONS)[number];

/** A manager's correction as stored. */
export interface AmendmentRow {
    readonly id: string;
    readonly staffId: string;
    readonly action: AmendAction;
    /** The clocking (or earlier added one) it corrects; null for an add. */
    readonly targetId: string | null;
    readonly kind: ClockKind | null;
    readonly at: number | null;
    readonly createdAt: number;
}

/** A clocking as it counts. An added one has the amendment's id and no original time. */
export interface EffectiveEvent {
    readonly id: string;
    readonly staffId: string;
    readonly kind: ClockKind;
    readonly at: number;
    /** The time it was clocked at; null when a manager added it. */
    readonly originalAt: number | null;
    readonly amended: boolean;
    readonly verified: boolean;
}

const RANK: Readonly<Record<ClockKind, number>> = { in: 0, breakStart: 1, breakEnd: 2, out: 3 };

function byTime(a: EffectiveEvent, b: EffectiveEvent): number {
    return a.at - b.at || RANK[a.kind] - RANK[b.kind];
}

/**
 * The clockings once every amendment applies, oldest correction first, sorted
 * by time. A correction of something outside what was read changes nothing.
 */
export function effectiveEvents(events: readonly ClockEventRow[], amendments: readonly AmendmentRow[]): EffectiveEvent[] {
    const live = new Map<string, EffectiveEvent>();
    for (const e of events) {
        live.set(e.id, { id: e.id, staffId: e.staffId, kind: e.kind, at: e.at, originalAt: e.at, amended: false, verified: e.verified !== false });
    }
    for (const a of [...amendments].sort((x, y) => x.createdAt - y.createdAt)) {
        if (a.action === "add") {
            if (a.kind && a.at !== null) live.set(a.id, { id: a.id, staffId: a.staffId, kind: a.kind, at: a.at, originalAt: null, amended: true, verified: true });
            continue;
        }
        const target = a.targetId ? live.get(a.targetId) : undefined;
        if (!target || target.staffId !== a.staffId) continue;
        if (a.action === "void") live.delete(target.id);
        else if (a.at !== null) live.set(target.id, { ...target, at: a.at, amended: true });
    }
    return [...live.values()].sort(byTime);
}

/** What a clocking does from a state; null when it is not allowed there. */
export function nextState(state: ClockState, kind: ClockKind): ClockState | null {
    if (state === "off") return kind === "in" ? "working" : null;
    if (state === "working") return kind === "breakStart" ? "onBreak" : kind === "out" ? "off" : null;
    return kind === "breakEnd" ? "working" : kind === "out" ? "off" : null;
}

/** The clockings a person may make next. */
export function allowedKinds(state: ClockState): ClockKind[] {
    return CLOCK_KINDS.filter((kind) => nextState(state, kind) !== null);
}

/** What holding a tag to the device does: clock in, back from a break, or out. */
export function tagKind(state: ClockState): ClockKind {
    return state === "off" ? "in" : state === "onBreak" ? "breakEnd" : "out";
}

export interface ClockStanding {
    readonly state: ClockState;
    /** When the state began (the last clocking that counted); null when off with nothing open. */
    readonly since: number | null;
    /** When the open working day began. */
    readonly spanStart: number | null;
    /** A working day was left open and is now a forgotten clock-out: the person reads as off. */
    readonly stale: boolean;
}

/** Where one person stands at `at`, from their clockings (any order; later ones are ignored). */
export function stateAt(events: readonly EffectiveEvent[], at: number): ClockStanding {
    let state: ClockState = "off";
    let since: number | null = null;
    let spanStart: number | null = null;
    for (const e of [...events].sort(byTime)) {
        if (e.at > at) break;
        // An open day long forgotten does not stop a new one.
        const current = state !== "off" && spanStart !== null && e.at - spanStart >= MISSING_AFTER_MS ? "off" : state;
        const next = nextState(current, e.kind);
        if (next === null) continue;
        state = next;
        since = e.at;
        spanStart = e.kind === "in" ? e.at : next === "off" ? null : spanStart;
    }
    if (state !== "off" && spanStart !== null && at - spanStart >= MISSING_AFTER_MS) {
        return { state: "off", since: null, spanStart: null, stale: true };
    }
    return { state, since, spanStart, stale: false };
}

export interface BreakSpan {
    readonly start: number;
    readonly end: number | null;
}

/** One working day: from a clock-in to its clock-out, with its breaks. */
export interface WorkSpan {
    readonly staffId: string;
    readonly start: number;
    /** Null while still open, or when the clock-out was forgotten. */
    readonly end: number | null;
    readonly breaks: readonly BreakSpan[];
    /** Worked time: the day less its breaks; so far for an open one, nothing for a forgotten one. */
    readonly workedMs: number;
    readonly breakMs: number;
    /** Open for longer than a working day, or followed by another clock-in: a manager closes it. */
    readonly missingOut: boolean;
    /** A manager moved, voided or added a clocking of this day. */
    readonly amended: boolean;
    /** Clocked offline with a PIN the server never checked. */
    readonly unverified: boolean;
    /** The clock-in that started it and the clock-out that ended it, for a correction. */
    readonly startId: string;
    readonly endId: string | null;
}

/** One person's clockings paired into working days, oldest first. */
export function workSpans(events: readonly EffectiveEvent[], now: number): WorkSpan[] {
    const spans: WorkSpan[] = [];
    let open: { staffId: string; start: number; startId: string; breaks: Array<{ start: number; end: number | null }>; amended: boolean; unverified: boolean } | null = null;
    const finish = (end: number | null, missing: boolean, endId: string | null = null) => {
        if (!open) return;
        const until = end ?? now;
        const breakMs = open.breaks.reduce((sum, b) => sum + Math.max(0, Math.min(b.end ?? until, until) - b.start), 0);
        const workedMs = missing ? 0 : Math.max(0, until - open.start - breakMs);
        spans.push({
            staffId: open.staffId,
            start: open.start,
            end,
            breaks: open.breaks.map((b) => ({ start: b.start, end: b.end })),
            workedMs,
            breakMs,
            missingOut: missing,
            amended: open.amended,
            unverified: open.unverified,
            startId: open.startId,
            endId
        });
        open = null;
    };
    for (const e of [...events].sort(byTime)) {
        const mark = () => {
            if (!open) return;
            open.amended ||= e.amended;
            open.unverified ||= !e.verified;
        };
        if (e.kind === "in") {
            // A second clock-in: the day before it was never closed.
            if (open) finish(null, true);
            open = { staffId: e.staffId, start: e.at, startId: e.id, breaks: [], amended: e.amended, unverified: !e.verified };
            continue;
        }
        if (!open) continue;
        const last = open.breaks[open.breaks.length - 1];
        if (e.kind === "breakStart") {
            if (last && last.end === null) continue;
            open.breaks.push({ start: e.at, end: null });
            mark();
        } else if (e.kind === "breakEnd") {
            if (!last || last.end !== null) continue;
            last.end = e.at;
            mark();
        } else {
            if (last && last.end === null) last.end = e.at;
            mark();
            finish(e.at, false, e.id);
        }
    }
    if (open) {
        const started: number = (open as { start: number }).start;
        finish(null, now - started >= MISSING_AFTER_MS);
    }
    return spans;
}

/** "07:45" from milliseconds, to the nearest minute; hours grow past 24. */
export function durationText(ms: number): string {
    const minutes = Math.round(Math.max(0, ms) / MINUTE);
    return `${Math.floor(minutes / 60)}:${String(minutes % 60).padStart(2, "0")}`;
}

/** The wall-clock time of an instant in a zone, "09:05". */
export function wallTime(at: number, zone: string): string {
    const parts = new Intl.DateTimeFormat("en-GB", { timeZone: zone, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(new Date(at));
    const hour = parts.find((p) => p.type === "hour")?.value ?? "00";
    const minute = parts.find((p) => p.type === "minute")?.value ?? "00";
    return `${hour.padStart(2, "0")}:${minute}`;
}

/** The instant a wall-clock time ("2026-11-30", "09:05") is at in a zone; null when either is not one. */
export function zonedInstant(day: string, time: string, zone: string): number | null {
    const parts = /^(\d{2}):(\d{2})$/.exec(time);
    if (!validDay(day) || !parts) return null;
    const hours = Number(parts[1]);
    const minutes = Number(parts[2]);
    if (hours > 23 || minutes > 59) return null;
    return dayStart(day, zone, hours * 60 + minutes).getTime();
}

const MONTH = /^(\d{4})-(0[1-9]|1[0-2])$/;

export function validMonth(value: string): boolean {
    return MONTH.test(value);
}

/** The month after "2026-12": "2027-01". */
export function nextMonth(month: string): string {
    const [y, m] = month.split("-").map(Number) as [number, number];
    return m === 12 ? `${y + 1}-01` : `${y}-${String(m + 1).padStart(2, "0")}`;
}

export function previousMonth(month: string): string {
    const [y, m] = month.split("-").map(Number) as [number, number];
    return m === 1 ? `${y - 1}-12` : `${y}-${String(m - 1).padStart(2, "0")}`;
}

/** The month an instant is in, on the venue's calendar. */
export function monthOf(at: number, zone: string): string {
    return localDay(at, zone).slice(0, 7);
}

/**
 * The instants a month's report reads between: from the Monday of the first
 * week that ends in it (overtime needs the whole week), plus a working day
 * before that, to the end of the month plus a day (a night shift's clock-out).
 */
export function monthWindow(month: string, zone: string): { start: Date; end: Date; from: Date; to: Date } {
    const first = `${month}-01`;
    const start = dayStart(first, zone);
    const end = dayStart(`${nextMonth(month)}-01`, zone);
    return { start, end, from: new Date(start.getTime() - WEEK_MS - MISSING_AFTER_MS), to: new Date(end.getTime() + MISSING_AFTER_MS) };
}

export interface SpanRow {
    readonly start: number;
    readonly end: number | null;
    readonly startText: string;
    readonly endText: string | null;
    readonly breaks: number;
    readonly breakMs: number;
    readonly workedMs: number;
    readonly missingOut: boolean;
    readonly amended: boolean;
    readonly unverified: boolean;
    readonly startId: string;
    readonly endId: string | null;
}

export interface DayRow {
    readonly day: string;
    readonly spans: readonly SpanRow[];
    readonly workedMs: number;
    readonly breakMs: number;
}

export interface WeekRow {
    /** Monday and Sunday of the week. */
    readonly from: string;
    readonly to: string;
    readonly workedMs: number;
    readonly expectedMs: number;
    readonly overtimeMs: number;
}

export interface WorkerMonth {
    readonly staffId: string;
    readonly name: string;
    readonly month: string;
    readonly weeklyMinutes: number;
    readonly days: readonly DayRow[];
    readonly weeks: readonly WeekRow[];
    readonly workedMs: number;
    readonly breakMs: number;
    readonly daysWorked: number;
    readonly overtimeMs: number;
    /** Forgotten clock-outs a manager still has to close. */
    readonly missing: number;
    readonly amended: number;
    readonly unverified: number;
}

/** The day of the week of "2026-11-30", 0 for Sunday. */
function weekday(day: string): number {
    return new Date(`${day}T00:00:00Z`).getUTCDay();
}

/** One person's month: their working days in it, and the weeks that end in it with their overtime. */
export function workerMonth(input: {
    readonly staffId: string;
    readonly name: string;
    readonly month: string;
    readonly zone: string;
    readonly weeklyMinutes: number;
    readonly spans: readonly WorkSpan[];
}): WorkerMonth {
    const dayOf = (span: WorkSpan) => localDay(span.start, input.zone);
    const inMonth = input.spans.filter((s) => dayOf(s).slice(0, 7) === input.month);
    const byDay = new Map<string, SpanRow[]>();
    for (const s of [...inMonth].sort((a, b) => a.start - b.start)) {
        const rows = byDay.get(dayOf(s)) ?? [];
        rows.push({
            start: s.start,
            end: s.end,
            startText: wallTime(s.start, input.zone),
            endText: s.end === null ? null : wallTime(s.end, input.zone),
            breaks: s.breaks.length,
            breakMs: s.breakMs,
            workedMs: s.workedMs,
            missingOut: s.missingOut,
            amended: s.amended,
            unverified: s.unverified,
            startId: s.startId,
            endId: s.endId
        });
        byDay.set(dayOf(s), rows);
    }
    const days: DayRow[] = [...byDay.entries()]
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([day, spans]) => ({ day, spans, workedMs: sum(spans, "workedMs"), breakMs: sum(spans, "breakMs") }));

    const weeklyMs = Math.max(0, input.weeklyMinutes) * MINUTE;
    const weeks: WeekRow[] = [];
    const last = addDays(`${nextMonth(input.month)}-01`, -1);
    for (let day = `${input.month}-01`; day <= last; day = addDays(day, 1)) {
        if (weekday(day) !== 0) continue;
        const monday = addDays(day, -6);
        const workedMs = input.spans.filter((s) => dayOf(s) >= monday && dayOf(s) <= day).reduce((total, s) => total + s.workedMs, 0);
        weeks.push({ from: monday, to: day, workedMs, expectedMs: weeklyMs, overtimeMs: Math.max(0, workedMs - weeklyMs) });
    }
    const all = days.flatMap((d) => d.spans);
    return {
        staffId: input.staffId,
        name: input.name,
        month: input.month,
        weeklyMinutes: input.weeklyMinutes,
        days,
        weeks,
        workedMs: sum(days, "workedMs"),
        breakMs: sum(days, "breakMs"),
        daysWorked: days.filter((d) => d.workedMs > 0).length,
        overtimeMs: weeks.reduce((total, w) => total + w.overtimeMs, 0),
        missing: all.filter((s) => s.missingOut).length,
        amended: all.filter((s) => s.amended).length,
        unverified: all.filter((s) => s.unverified).length
    };
}

function sum<K extends string>(rows: ReadonlyArray<Record<K, number>>, key: K): number {
    return rows.reduce((total, row) => total + row[key], 0);
}

/**
 * When a clocking counts. Sent live it is the server's clock, whatever the
 * device's says. Kept in a device's queue while the server was out of reach
 * (`offlineAt` set), it is the device's clock when it was pressed - never later
 * than it arrived, and not believed beyond `OFFLINE_TRUST_MS`. The device's
 * time is kept beside it either way.
 */
export function clockedAt(received: number, deviceAt: number | undefined, offlineAt: number | undefined): { at: number; deviceAt: number | null } {
    const pressed = deviceAt ?? offlineAt;
    const kept = pressed === undefined ? null : pressed;
    if (offlineAt === undefined || pressed === undefined) return { at: received, deviceAt: kept };
    if (pressed > received || received - pressed > OFFLINE_TRUST_MS) return { at: received, deviceAt: kept };
    return { at: pressed, deviceAt: kept };
}

/** Weekly hours as typed ("40", "37,5", "37.5") in minutes; null when left empty, "bad" when not hours. */
export function typedWeeklyMinutes(text: string): number | null | "bad" {
    const clean = text.trim().replace(",", ".");
    if (clean === "") return null;
    if (!/^\d{1,3}(\.\d{1,2})?$/.test(clean)) return "bad";
    const minutes = Math.round(Number(clean) * 60);
    return minutes <= 100 * 60 ? minutes : "bad";
}
