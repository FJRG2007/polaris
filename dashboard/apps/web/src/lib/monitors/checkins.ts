/**
 * When a watched job is expected to report, and what a missing or late report
 * means. A schedule is a cron expression in a time zone, or a plain interval
 * counted from the last report. Pure.
 */

import type { CheckOutcome } from "./checks";
import { nextCronRun, parseCron } from "@polaris/core";

/** A report this long before its time still counts for it: clocks differ. */
export const EARLY_MS = 30_000;
/** Missed runs written down in one pass, however long nothing ran. */
export const MAX_MISSED_PER_PASS = 20;

export interface CheckinState {
    /** Empty for a plain interval. */
    readonly cron: string;
    readonly timeZone: string;
    readonly intervalSec: number;
    readonly graceSec: number;
    readonly armedAt: Date;
    /** The last finished report. */
    readonly lastBeatAt: Date | null;
    readonly beatDown: boolean;
    /** Set while a run that said it started has not finished. */
    readonly runStartedAt: Date | null;
}

/** When the report after `anchor` is due, or null for a schedule that never fires. */
export function dueAfter(state: CheckinState, anchor: Date): Date | null {
    if (!state.cron) return new Date(anchor.getTime() + state.intervalSec * 1000);
    try {
        return nextCronRun(
            parseCron(state.cron),
            new Date(anchor.getTime() + EARLY_MS),
            state.timeZone || "UTC"
        );
    } catch {
        return null;
    }
}

/** The finished report that counts since the monitor was armed, if any. */
function beatOf(state: CheckinState): Date | null {
    return state.lastBeatAt && state.lastBeatAt >= state.armedAt ? state.lastBeatAt : null;
}

/** The start of the run still going, if any. */
function startOf(state: CheckinState): Date | null {
    const started = state.runStartedAt;
    if (!started || started < state.armedAt) return null;
    const beat = beatOf(state);
    return beat && beat >= started ? null : started;
}

/** What the schedule is counted from. */
function anchorOf(state: CheckinState): Date {
    return startOf(state) ?? beatOf(state) ?? state.armedAt;
}

/** Whether a new run reporting at `at` is past its expected time, grace included. */
export function isLate(state: CheckinState, at: Date): boolean {
    // The finish of a run that started: its start already was the arrival.
    if (startOf(state)) return false;
    const due = dueAfter(state, anchorOf(state));
    return due !== null && at.getTime() > due.getTime() + state.graceSec * 1000;
}

/** How the monitor stands now; null while there is nothing to say yet. */
export function checkinOutcome(state: CheckinState, now: Date): CheckOutcome | null {
    const down = (error: CheckOutcome["error"]): CheckOutcome => ({
        ok: false,
        latencyMs: null,
        error
    });
    const grace = state.graceSec * 1000;
    const started = startOf(state);
    if (started) return now.getTime() > started.getTime() + grace ? down("noFinish") : null;
    const beat = beatOf(state);
    const due = dueAfter(state, beat ?? state.armedAt);
    if (due && now.getTime() > due.getTime() + grace) return down("noBeat");
    if (!beat) return null;
    if (state.beatDown) return down("reportedDown");
    return { ok: true, latencyMs: null, error: null };
}

/**
 * The expected times that have gone by unanswered and are not yet written down:
 * those after `recorded`, the last one that was.
 */
export function missedSlots(state: CheckinState, recorded: Date | null, now: Date): Date[] {
    if (startOf(state)) return [];
    const anchor = anchorOf(state);
    const slots: Date[] = [];
    let slot = dueAfter(state, recorded && recorded > anchor ? recorded : anchor);
    // After a long silence only the latest are written, not every one since.
    const following = slot && dueAfter(state, slot);
    if (slot && following) {
        const span = (following.getTime() - slot.getTime()) * MAX_MISSED_PER_PASS;
        const oldest = now.getTime() - state.graceSec * 1000 - span;
        if (slot.getTime() < oldest) slot = dueAfter(state, new Date(oldest));
    }
    while (
        slot &&
        slots.length < MAX_MISSED_PER_PASS &&
        now.getTime() > slot.getTime() + state.graceSec * 1000
    ) {
        slots.push(slot);
        slot = dueAfter(state, slot);
    }
    return slots;
}

/**
 * What the screen says is coming: the next expected time, and whether the one
 * before it is running late (due, still within grace) or was missed.
 */
export function expectation(
    state: CheckinState,
    now: Date
): { readonly nextAt: Date | null; readonly overdue: "late" | "missed" | null } {
    if (startOf(state)) return { nextAt: null, overdue: null };
    const due = dueAfter(state, anchorOf(state));
    if (!due || due >= now) return { nextAt: due, overdue: null };
    if (now.getTime() <= due.getTime() + state.graceSec * 1000) {
        return { nextAt: due, overdue: "late" };
    }
    // Past it: a cron schedule has a next time; an interval has none until
    // something reports.
    return { nextAt: state.cron ? dueAfter(state, now) : null, overdue: "missed" };
}
