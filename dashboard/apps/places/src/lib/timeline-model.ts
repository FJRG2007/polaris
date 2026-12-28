/**
 * The arithmetic of the timeline, apart from the screen that draws it.
 *
 * Time here is epoch milliseconds, because a track is a line and everything on it
 * is a position along that line. Pure, shared by the server (which clamps and
 * bounds what it sends) and the browser (which draws and seeks), so both decide
 * the same things the same way - and so each rule is a test instead of a drag.
 */

/** One stretch of recording, as the recorder wrote it. */
export interface ClipSpan {
    readonly id: string;
    readonly start: number;
    readonly end: number;
    readonly reason: string;
    /** The event that started it, for a recording kept on movement. */
    readonly cause?: ClipCause | null;
    /** Set on a span standing for several clips of a dense lane. */
    readonly count?: number;
}

/** A stretch of time whose real clips have all been read. */
export interface Stretch {
    readonly from: number;
    readonly to: number;
    /** Cut at the most one read returns, so there is more just past `to`. */
    readonly partial: boolean;
    readonly clips: readonly ClipSpan[];
}

/** The newest stretch that holds this instant. */
export function covering<S extends Stretch>(stretches: readonly S[], at: number): S | null {
    for (let index = stretches.length - 1; index >= 0; index -= 1) {
        const item = stretches[index]!;
        if (item.from <= at && at <= item.to) return item;
    }
    return null;
}

/** The clips of one camera that started between two instants: how a span names
 *  what it stands for. */
export interface ClipRange {
    readonly cameraId: string;
    readonly from: number;
    readonly to: number;
}

export function rangeFilter(range: ClipRange) {
    return {
        cameraId: range.cameraId,
        startedAt: { gte: new Date(range.from), lte: new Date(range.to) }
    };
}

/** How many recordings a list of clips and spans stands for. */
export function recordingsIn(items: readonly { count?: number }[]): number {
    return items.reduce((total, item) => total + (item.count ?? 1), 0);
}

/** The most recordings one press saves: each is a whole file. */
export const SAVE_CEILING = 50;

/** The most spans one request names. */
export const RANGE_CEILING = 500;

export interface ClipCause {
    readonly at: number;
    readonly kind: string;
    readonly label: string | null;
    readonly zones: readonly string[];
}

/** Why a recording was kept, in the words the screen has for it. */
export function causeOf(clip: ClipSpan): "continuous" | "motion" | "manual" {
    return clip.reason === "continuous" || clip.reason === "manual" ? clip.reason : "motion";
}

/** How many cameras the picture can be split into. */
export const TILE_COUNTS = [1, 2, 4, 9] as const;

/**
 * The camera in each slot of the grid: what was picked for it, otherwise the
 * focused one first and then the rest in order, none of them twice.
 */
export function gridCameras(
    ids: readonly string[],
    focused: string,
    picks: readonly (string | undefined)[],
    count: number
): string[] {
    // One camera has no picker: it is always the focused one.
    if (count <= 1) return ids.includes(focused) ? [focused] : ids.slice(0, 1);
    const slots = Array.from({ length: Math.min(count, ids.length) }, (_, index) => {
        const pick = picks[index];
        return pick && ids.includes(pick) ? pick : null;
    });
    const used = new Set(slots.filter(Boolean));
    const spare = [focused, ...ids].filter((id) => ids.includes(id));
    return slots.map((slot) => {
        if (slot) return slot;
        const next = spare.find((id) => !used.has(id))!;
        used.add(next);
        return next;
    });
}

/** The recording a tile keeps playing: the one it holds while that still covers
 *  the instant - recordings on movement overlap, and jumping to the newer one
 *  mid-play would skip - otherwise whichever covers it. */
export function heldClip(
    clips: readonly ClipSpan[],
    held: ClipSpan | null,
    at: number
): ClipSpan | null {
    const current = held ? clips.find((clip) => clip.id === held.id) : undefined;
    if (current && current.start <= at && at <= current.end) return current;
    return clipAt(clips, at);
}

/** Whether a picture is far enough from where it should be to be moved. Wider at
 *  speed: moving it for every report would be all it ever did. */
export function drifted(seconds: number, wanted: number, speed: number): boolean {
    return Math.abs(seconds - wanted) > Math.max(0.7, speed * 0.5);
}

/** A visible stretch of recording: adjacent clips folded into one. */
export interface Span {
    readonly start: number;
    readonly end: number;
    /** True when every clip in it was kept for being continuous, which draws as a
     *  solid bar; a motion span draws as a mark. */
    readonly continuous: boolean;
}

/** Two clips this close are one recording: segments are written back to back and
 *  the gap between them is a reconnect, not a hole worth drawing. */
export const JOIN_GAP_MS = 3_000;

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

/** The least and the most time the tracks show at once. */
export const MIN_SCALE = MINUTE;
export const MAX_SCALE = 24 * HOUR;

export interface TimeWindow {
    readonly from: number;
    readonly to: number;
}

/** A window zoomed by `factor` (below 1 is in), keeping the instant `fraction` of
 *  the way along it exactly where it is, which is what keeps the moment under the
 *  cursor still. */
export function zoomAt(window: TimeWindow, factor: number, fraction: number): TimeWindow {
    const size = window.to - window.from;
    const next = Math.min(MAX_SCALE, Math.max(MIN_SCALE, size * factor));
    const at = Math.min(1, Math.max(0, fraction));
    const from = Math.round(window.from + at * (size - next));
    return { from, to: from + Math.round(next) };
}

/** A window moved by `ms`, never pushed further into the future than it is. */
export function panBy(window: TimeWindow, ms: number, now: number): TimeWindow {
    const by = Math.round(ms > 0 ? Math.min(ms, Math.max(0, now - window.to)) : ms);
    return { from: window.from + by, to: window.to + by };
}

/** Fold clips into the stretches to draw, clamped to the window. Input order does
 *  not matter. */
export function mergeSpans(clips: readonly ClipSpan[], from: number, to: number): Span[] {
    const inside = clips
        .filter((clip) => clip.end > from && clip.start < to)
        .map((clip) => ({
            start: Math.max(clip.start, from),
            end: Math.min(clip.end, to),
            continuous: clip.reason === "continuous"
        }))
        .sort((a, b) => a.start - b.start);
    const merged: Span[] = [];
    for (const piece of inside) {
        const last = merged[merged.length - 1];
        if (last && piece.start - last.end <= JOIN_GAP_MS) {
            merged[merged.length - 1] = {
                start: last.start,
                end: Math.max(last.end, piece.end),
                continuous: last.continuous && piece.continuous
            };
        } else merged.push(piece);
    }
    return merged;
}

/** The clip that holds this instant, or null when nothing was recorded then. */
export function clipAt(clips: readonly ClipSpan[], at: number): ClipSpan | null {
    let found: ClipSpan | null = null;
    for (const clip of clips) {
        if (clip.start <= at && at <= clip.end && (!found || clip.start > found.start))
            found = clip;
    }
    return found;
}

/** Where recording resumes after this instant, or null when it never does in what
 *  is loaded. What "jump to the next recording" and a click on a gap use. */
export function nextRecording(clips: readonly ClipSpan[], at: number): ClipSpan | null {
    let found: ClipSpan | null = null;
    for (const clip of clips) {
        if (clip.start > at && (!found || clip.start < found.start)) found = clip;
    }
    return found;
}

/** An instant as a fraction (0-1) of the way along a window. */
export function fractionOf(at: number, from: number, to: number): number {
    return to > from ? Math.min(1, Math.max(0, (at - from) / (to - from))) : 0;
}

/** The instant a fraction of a window stands for. */
export function instantAt(fraction: number, from: number, to: number): number {
    return Math.round(from + Math.min(1, Math.max(0, fraction)) * (to - from));
}

/** The window of `scale` milliseconds centered on an instant, never reaching past
 *  `now`: nothing has been recorded in the future, and a track that ends there
 *  shows what the day actually holds. */
export function windowAround(center: number, scale: number, now: number): { from: number; to: number } {
    let from = center - scale / 2;
    let to = from + scale;
    if (to > now) {
        to = now;
        from = to - scale;
    }
    return { from: Math.round(from), to: Math.round(to) };
}

/** A calendar day, local time, as a window: midnight to the next one, or to now
 *  for today. `day` is any instant inside it. */
export function dayWindow(day: number, now: number): { from: number; to: number } {
    const start = new Date(day);
    start.setHours(0, 0, 0, 0);
    const end = new Date(start);
    end.setDate(end.getDate() + 1);
    return { from: start.getTime(), to: Math.min(end.getTime(), Math.max(now, start.getTime() + 1)) };
}

/** The tick spacing that keeps labels apart: about one a hundred pixels wide
 *  track-wise, rounded to a spacing people read ("every 15 minutes"). */
export function tickEvery(scale: number, width: number): number {
    const wanted = scale / Math.max(1, Math.floor(width / 110));
    const steps = [5_000, 10_000, 15_000, 30_000, MINUTE, 2 * MINUTE, 5 * MINUTE, 10 * MINUTE, 15 * MINUTE, 30 * MINUTE, HOUR, 2 * HOUR, 3 * HOUR, 6 * HOUR];
    return steps.find((step) => step >= wanted) ?? 6 * HOUR;
}

/** What the soonest earlier or later of a set of instants is. */
export function neighborOf(
    instants: readonly number[],
    at: number,
    direction: "previous" | "next"
): number | null {
    let best: number | null = null;
    for (const instant of instants) {
        if (direction === "next" && instant > at && (best === null || instant < best)) best = instant;
        if (direction === "previous" && instant < at && (best === null || instant > best)) best = instant;
    }
    return best;
}

/** `lane` of a camera in words the lane can say when there is nothing to draw. */
export type EmptyLane = "recordingOff" | "noDetector" | "nothingInWindow" | null;

export function emptyLane(recording: string, spans: readonly Span[], detects = true): EmptyLane {
    if (spans.length > 0) return null;
    if (recording === "off") return "recordingOff";
    // On movement with nothing looking for movement is never going to record.
    return recording === "motion" && !detects ? "noDetector" : "nothingInWindow";
}

function two(value: number): string {
    return String(value).padStart(2, "0");
}

/** An instant as the value a date field holds: local `YYYY-MM-DD`, or with the
 *  time `YYYY-MM-DDTHH:mm`. */
export function toInputValue(at: number, mode: "date" | "datetime"): string {
    const date = new Date(at);
    const day = `${date.getFullYear()}-${two(date.getMonth() + 1)}-${two(date.getDate())}`;
    return mode === "date" ? day : `${day}T${two(date.getHours())}:${two(date.getMinutes())}`;
}

/** What a date field holds, as an instant; null for empty or unreadable. */
export function fromInputValue(value: string): number | null {
    if (!value) return null;
    const at = new Date(value.includes("T") ? value : `${value}T00:00`).getTime();
    return Number.isNaN(at) ? null : at;
}
