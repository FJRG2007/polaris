/**
 * Exceptions to a confirmed recurring movement's schedule: one occurrence
 * skipped, moved to another day, or for another amount. Ported from the
 * source app's `RecurringOccurrenceException`. Client-safe.
 */

export const EXCEPTION_ACTIONS = ["skip", "move", "amount"] as const;
export type ExceptionAction = (typeof EXCEPTION_ACTIONS)[number];

export interface OccurrenceException {
    /** The scheduled day it replaces. */
    readonly occurrence: string;
    readonly action: ExceptionAction;
    readonly movedTo: string | null;
    readonly amountCents: number | null;
}

export interface Occurrence {
    readonly date: string;
    /** Signed: money out is negative. */
    readonly cents: number;
    /** The scheduled day, kept so the screen can undo or change the exception. */
    readonly scheduled: string;
    readonly exception: ExceptionAction | null;
}

/**
 * The schedule's `dates` with `exceptions` applied, each at `cents` unless
 * changed: a skipped one is gone, a moved one is on its new day (kept only
 * when that day is still within [from, to]), sorted by day.
 */
export function applyExceptions(dates: readonly string[], cents: number, exceptions: readonly OccurrenceException[], from: string, to: string): Occurrence[] {
    const byDay = new Map(exceptions.map((one) => [one.occurrence, one]));
    const sign = cents < 0 ? -1 : 1;
    const out: Occurrence[] = [];
    for (const scheduled of dates) {
        const exception = byDay.get(scheduled);
        if (!exception) out.push({ date: scheduled, cents, scheduled, exception: null });
        else if (exception.action === "move" && exception.movedTo) {
            if (exception.movedTo >= from && exception.movedTo <= to) out.push({ date: exception.movedTo, cents, scheduled, exception: "move" });
        } else if (exception.action === "amount" && exception.amountCents !== null) out.push({ date: scheduled, cents: sign * exception.amountCents, scheduled, exception: "amount" });
    }
    return out.sort((a, b) => a.date.localeCompare(b.date));
}
